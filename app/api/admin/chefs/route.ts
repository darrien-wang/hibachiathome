import { type NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { can, resolveAdminActor, type AdminActor } from "@/lib/admin-auth"
import { chefPayCents, chefPayCentsFrac, docState, payableHeads, tableChairCents, taxMissing, travelCompCents, CARD_FEE_RATE, CHAIR_ONLY_CENTS, KID_HEAD_FACTOR, TABLE_CHAIR_PER_HEAD_CENTS, TABLE_ONLY_CENTS, TRAVEL_FREE_MILES, TRAVEL_BASE_CENTS, TRAVEL_PER_MILE_CENTS, REVIEW_PLAIN_CENTS, REVIEW_PHOTO_CENTS, prepFeeCentsOf, applyChefPayRule, describeChefPayRule, normalizeChefPayRule, type ChefPayRule, type ChefRate, type HeadCounts } from "@/lib/chef-pay"
import { randomBytes } from "node:crypto"
import { partyHeadCounts, weightedHeads } from "@/lib/party-heads"
import { setupCountsOf, type InvoiceLite } from "@/lib/prep-bom"
import { logisticsLedgerRows, sumCents, sumHeads, type LogisticsOrder } from "@/lib/logistics-pay"
import { registerFinalPayment } from "@/lib/final-payment"
import { assetLabel } from "@/lib/staff-assets"
import { cardShareFor, orderSharers } from "@/lib/card-tip-split"
import { shareFractions, shareSplitText, shareUnits } from "@/lib/guest-share"
import { chefDriveMiles, type DriveMiles } from "@/lib/chef-drive-miles"
import { CARD_PROCESSING_RATE, cardProcessingFeeInside, DEFAULT_SALES_TAX_RATE, normalizePricingTerms, pricingTermsFor, salesTaxOn, type PricingTerms } from "@/config/pricing-rules"
import { formatTaxRate } from "@/lib/sales-tax-rate"
import { MAX_CHEFS, normalizeDispatchPlan, rulePlan, type DispatchPlan } from "@/lib/dispatch-plan"
import { lintOrderStaffing, orderPaidHeads, type OrderForPlan } from "@/lib/dispatch-plan-order"
import {
  batchNoticeText,
  chefNoticeSummaryZh,
  chefsRemovedByAssign,
  helpersRemovedByAssign,
  logChefNotices,
  notifyRemovedChefs,
  partyLabelZh,
  sendSheetsToNewTeam,
  sheetSendErrorZh,
  sheetSendSummaryZh,
  staleHolders,
  type BatchAdded,
  type BatchOff,
  type ChefNoticeResult,
  type PartyRef,
  type SheetLink,
  type SheetSendInput,
  type SheetSendResult,
} from "@/lib/chef-notify"
import { ackNotices } from "@/lib/chef-notices"
import { sendSms, toE164 } from "@/lib/sms-thread"
import { phoneDigits10 } from "@/lib/staff-phones"
import { roleOf, STAFF_ROLES } from "@/lib/staff-roles"
import { isOutsourced, keepOutsourcedMark, outsourceBlocker, outsourcedMark, partnerInvoiceUrl, withOutsourcedMark, type OutsourcedMark } from "@/lib/outsourced"
import { apprenticesOf, keepApprentices, MAX_APPRENTICES, nextApprentices, withApprentices } from "@/lib/apprentices"
import { newInvoiceToken } from "@/lib/partner-invoice"
import { assignPartner } from "@/lib/partner-settlement-server"
import { instantToWallIso } from "@/lib/first-response"
import { getStripeServerClient } from "@/lib/stripe-server"
import { loadPaidTips, recomputePaidGratuity, stripeSessionTipFetcher, sumPaidTips } from "@/lib/paid-gratuity"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

// 员工（厨师 + 后勤）· 名单、派单、表现、文件、结算。
// staff_members.role：chef 走下面这一整套；logistics（备货，兼职）不派单，
// 她做了哪几单逐单勾（mark_logistics），勾上的单按人头算（lib/logistics-pay.ts），每周日结。
//   GET                    -> { chefs: ChefSummary[], assignments: {orderId: [...]}, alertsCount }
//   GET ?id=<staff uuid>   -> { chef, shifts, performance, files, settlements, assets }
//   GET ?file=<file uuid>  -> 302 to a signed URL (1 h) of the stored file
//   POST { action, ... }   -> see ACTIONS below
// 2026-11-11（D-1111-03）：assign / assign_helpers 把人换下来时，收到过备料单的那位自动
// 收到一条中文短信、备料单链接作废（lib/chef-notify.ts）；dry_run:true 只看不写不发。
// ack_text = 这位师傅发来的不用回了；confirm_notice = 师傅用别的方式确认了改动。
// assign：这单的备料单已经发出去过，新名单里还没有的人当场自动发（老板 2026-11-12 D-1112-01
// 「给师傅更新发也是直接发」），返回 sheets / sheetNotice 说发给了谁、谁没发到（没发到的进收件箱）。
// set_outsourced（老板 2026-11-18，lib/outsourced.ts）：这单交给合作公司做 / 改回直营。标外包时这单
// 派的人（师傅和帮手）全部撤下，和排班图上把名字点掉一样只改名单、不发短信；拿过备料单的人在日地图
// 「通知改动」里通知。外包单不能再派人、发备料单（409 code outsourced），先改回直营。
// send_sheet：2026-11-13 起每位师傅一场一条链接：他手里有能打开的，发票应用就在那条上更新、短信发同一个网址，
// 一条都没有才新开（11-11 到 11-13 是每发一次换一条新的、旧的作废）。resent:true = 他原来就有一条（现在是原链接更新）。
// Money is cents everywhere. Pay per shift = base + (share - head_from) × per_head,
// share = the chef's head count when several chefs work one party.

const BUCKET = "party-photos"
// 备料单的份量快照、令牌和 213 线短信都在发票工具那边，工作台只做代理。
const INVOICE_APP_ORIGIN = "https://invoice.realhibachi.com"
// What a viewer without the chef_sensitive perm (坐席) never receives: pay,
// settlement, cash, documents, tax. Media files and reviews stay visible.
const MEDIA_KINDS = new Set(["photo", "video", "other"])
const SENSITIVE_STAFF_FIELDS = ["base_pay_cents", "head_from", "per_head_cents", "billing_cycle", "last_settled_at", "food_handler_no", "food_handler_exp", "id_type", "id_last4", "id_exp", "tax_form", "tax_legal_name", "tax_id_last4", "tax_address"]
function publicStaff(s: Staff): Staff {
  const out: Staff = { ...s }
  for (const k of SENSITIVE_STAFF_FIELDS) delete out[k]
  return out
}
const hideShiftMoney = <T extends { payCents: number; cashCents: number; cashSource: string; settledAt: string | null }>(x: T): T => ({ ...x, prepFeeCents: 0, payCents: 0, cashCents: 0, cardTipCents: 0, cardGrossCents: 0, cardFeeCents: 0, cashTipCents: 0, paySettledCents: 0, tablesCents: 0, travelCents: 0, reviewCents: 0, cashSource: "none", settledAt: null })
const ACTIVE_ASSIGNMENT = ["tentative", "confirmed", "completed"]
// 帮手（学徒跟台，老板 2026-10-13）：也记在 order_staff_assignments，角色是 assistant_chef。
// 帮手不拿这场的工钱、不分人头、不进结算——所以这个文件里所有"这场有哪些师傅"的读法都
// 把这个角色排除掉，只有 assign_helpers 和日历排班图去读写它。
const HELPER_ROLE = "assistant_chef"
const STAFF_COLUMNS =
  "id, full_name, display_name, staff_type, role, pay_start_date, status, email, phone, notes, is_bookable, allow_customer_request, wechat, base_pay_cents, head_from, per_head_cents, skills, areas, billing_cycle, last_settled_at, food_handler_no, food_handler_exp, id_type, id_last4, id_exp, tax_form, tax_legal_name, tax_id_last4, tax_address, created_at, updated_at"
const ORDER_COLUMNS = "id, order_no, customer_name, customer_phone, event_start, event_address, guest_adult_count, guest_child_count, order_status, balance_due_cents, quoted_total_cents, service_duration_minutes, invoice_data, created_at, source_metadata"

type Staff = Record<string, unknown> & { id: string }
type Assignment = {
  id: string
  order_id: string
  staff_member_id: string
  assignment_status: string
  guest_share: number | null
  pay_cents: number | null
  cash_collected_cents: number | null
  settled_at: string | null
  notes: string | null
  created_at: string
  settlement_method: SettleMethod | null
  card_gross_cents: number | null
  card_fee_cents: number | null
  card_tip_cents: number | null
  cash_tip_cents: number | null
  settlement_ref: string | null
  settlement_note: string | null
  pay_settled_at: string | null
  pay_settled_cents: number | null
  tables_cents: number | null
  travel_cents: number | null
  prep_fee_cents: number | null
  comp_breakdown: Record<string, unknown> | null
  has_tables_override: boolean | null
  /** 结算页定的这场一口价（2026-11-13）：不算人头/桌椅/路费/加工费，也不参与平分人头。 */
  pay_fixed_cents?: number | null
  review_plain_count: number
  review_photo_count: number
  review_cents: number | null
}
type SettleMethod = "cash" | "card" | "prepaid" | "other"
const SETTLE_METHODS = new Set<SettleMethod>(["cash", "card", "prepaid", "other"])
type OrderLite = {
  service_duration_minutes?: number | null
  created_at?: string | null
  id: string
  order_no: string | null
  customer_name: string | null
  customer_phone: string | null
  event_start: string | null
  event_address: string | null
  guest_adult_count: number | null
  guest_child_count: number | null
  order_status: string | null
  balance_due_cents: number | null
  quoted_total_cents: number | null
  invoice_data?: Record<string, unknown> | null
  source_metadata?: Record<string, unknown> | null
  /** Special head rule from the order's lead (leads.chef_pay_rule), attached by loadWorld. */
  chef_pay_rule?: ChefPayRule | null
  /** 这单的料是后勤备的（staff_order_pay 里有人），师傅要扣食材加工费。loadWorld 带上。 */
  logi_prepped?: boolean
}

/** Which pricing terms a party bills under: what the invoice recorded, else the order's age. */
function termsOfOrder(o: { invoice_data?: Record<string, unknown> | null; created_at?: string | null }): PricingTerms {
  const stored = o.invoice_data?.pricingTerms
  return typeof stored === "string" ? normalizePricingTerms(stored) : pricingTermsFor(o.created_at ?? null)
}

type PartyTax = { taxCents: number; rateLabel: string; source: "address" | "default" | "none" }

/**
 * The sales tax on a v2 party, for netting a card payment: the invoice engine's
 * live figure first (its balance API carries the rate for the party address),
 * else the rate the saved invoice recorded applied to the listed total
 * (quoted_total_cents is the cash total), else the default rate - flagged, so
 * nobody books a settlement on an estimate without knowing. Never a constant.
 */
async function invoiceTaxFor(orderId: string, ord: { quoted_total_cents?: number | null; invoice_data?: Record<string, unknown> | null } | null): Promise<PartyTax> {
  try {
    const res = await fetch(`${INVOICE_APP_ORIGIN}/api/self-service/orders/balance`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ orderId }),
    })
    const j = (await res.json().catch(() => ({}))) as { found?: boolean; salesTax?: number; salesTaxRate?: number; salesTaxRateSource?: "address" | "default" | "none" }
    if (res.ok && j.found && typeof j.salesTax === "number" && typeof j.salesTaxRate === "number") {
      return { taxCents: Math.round(j.salesTax * 100), rateLabel: formatTaxRate(j.salesTaxRate), source: j.salesTaxRateSource ?? "address" }
    }
  } catch {
    // fall through to the saved invoice
  }
  const inv = ord?.invoice_data ?? {}
  const stored = typeof inv.salesTaxRate === "number" ? inv.salesTaxRate : null
  const rate = stored ?? DEFAULT_SALES_TAX_RATE
  const listed = Math.max(0, ord?.quoted_total_cents ?? 0) / 100
  return { taxCents: Math.round(salesTaxOn(listed, rate) * 100), rateLabel: formatTaxRate(rate), source: stored != null ? "address" : "default" }
}

const ptToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" })

// event_start 是墙上时间按 UTC 存的，所以"现在"也要换成 PT 墙上时间再比，
// 否则会差 7 小时。"办了" = 开席满 1 小时（2026-10-10 老板：7 点的台 8:45 已经
// 炒完收了钱，页面还按"开席 + 时长 + 30 分钟"= 9:30 之前都叫"还没办 / 提前结算"）。
// 开席一小时后这台就是当天的场，怎么收的钱老板已经知道了。
const ptNowWall = () => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
      .formatToParts(new Date())
      .map((x) => [x.type, x.value]),
  )
  return `${p.year}-${p.month}-${p.day}T${p.hour === "24" ? "00" : p.hour}:${p.minute}`
}
function partyEndedAt(o: OrderLite): string | null {
  if (!o.event_start) return null
  const ms = Date.parse(o.event_start)
  if (!Number.isFinite(ms)) return null
  return new Date(ms + 60 * 60_000).toISOString().slice(0, 16)
}
const eventYmd = (iso: string | null) => (iso ? iso.slice(0, 10) : "")
const rateOf = (s: Staff): ChefRate => ({ base_pay_cents: Number(s.base_pay_cents ?? 0), head_from: Number(s.head_from ?? 16), per_head_cents: Number(s.per_head_cents ?? 0) })
const nameOf = (s: Staff) => String(s.display_name ?? s.full_name ?? "").trim() || "未命名"
const guestsOf = (o: OrderLite) => (o.guest_adult_count ?? 0) + (o.guest_child_count ?? 0)

async function loadWorld(supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>) {
  const [{ data: staff }, { data: assignments }, { data: sheets }] = await Promise.all([
    supabase.from("staff_members").select(STAFF_COLUMNS).neq("status", "deleted").order("display_name", { ascending: true }),
    supabase
      .from("order_staff_assignments")
      .select("id, order_id, staff_member_id, assignment_status, guest_share, pay_cents, cash_collected_cents, settled_at, notes, created_at, settlement_method, card_gross_cents, card_fee_cents, card_tip_cents, cash_tip_cents, settlement_ref, settlement_note, pay_settled_at, pay_settled_cents, tables_cents, travel_cents, prep_fee_cents, comp_breakdown, has_tables_override, pay_fixed_cents, review_plain_count, review_photo_count, review_cents")
      .in("assignment_status", ACTIVE_ASSIGNMENT)
      .neq("assignment_role", HELPER_ROLE)
      .limit(2000),
    supabase.from("chef_sheet_links").select("order_id, staff_member_id, assignment_id, cash_collected_cents, tip_reported_cents, collected_at").not("collected_at", "is", null).limit(2000),
  ])
  const orderIds = Array.from(new Set((assignments ?? []).map((a) => a.order_id)))
  const { data: orders } = orderIds.length ? await supabase.from("orders").select(ORDER_COLUMNS).in("id", orderIds) : { data: [] as OrderLite[] }
  const orderMap = new Map<string, OrderLite>()
  for (const o of (orders ?? []) as OrderLite[]) orderMap.set(o.id, o)
  // 谈价时定在线索上的特殊人头规则（lib/chef-pay.ts ChefPayRule），顺着订单的
  // lead_id 带过来 —— 派师傅、结账的人不用记得手改工钱（老板 2026-10-10）。
  const leadOf = (o: OrderLite) => String(o.source_metadata?.lead_id ?? "")
  const leadIds = Array.from(new Set([...orderMap.values()].map(leadOf).filter((id) => /^[0-9a-f-]{36}$/i.test(id))))
  if (leadIds.length) {
    const { data: ruled } = await supabase.from("leads").select("id, chef_pay_rule").in("id", leadIds).not("chef_pay_rule", "is", null)
    const byLead = new Map((ruled ?? []).map((r) => [String(r.id), normalizeChefPayRule(r.chef_pay_rule)]))
    for (const o of orderMap.values()) {
      const rule = byLead.get(leadOf(o))
      if (rule) o.chef_pay_rule = rule
    }
  }
  // 后勤备料的单（订单弹窗"备货负责人"/员工结算页勾的）：师傅这场扣食材加工费。
  if (orderMap.size) {
    const { data: prepped } = await supabase.from("staff_order_pay").select("order_id").in("order_id", [...orderMap.keys()])
    for (const p of prepped ?? []) {
      const o = orderMap.get(String(p.order_id))
      if (o) o.logi_prepped = true
    }
  }
  // Cash the chef reported on the prep sheet, latest per order+chef.
  const cashReported = new Map<string, number>()
  for (const s of sheets ?? []) {
    const k = `${s.order_id}|${s.staff_member_id}`
    if (!cashReported.has(k)) cashReported.set(k, Number(s.cash_collected_cents ?? 0))
  }
  // 路费里程：还没定下路费的单都按地址量一遍（结过的场冻结在 travel_cents 里），
  // 和发票上的里程取大的 —— 规则见 shiftOf。
  const unpriced = new Set(((assignments ?? []) as Assignment[]).filter((a) => a.travel_cents == null).map((a) => a.order_id))
  const needMiles = [...orderMap.values()].filter((o) => unpriced.has(o.id))
  const drive = await chefDriveMiles(supabase, needMiles)
  return { staff: (staff ?? []) as Staff[], assignments: (assignments ?? []) as Assignment[], orderMap, cashReported, drive }
}

// ---- 帮手（学徒跟台）：跟过哪几台 ----
type HelpRow = { orderId: string; orderNo: string | null; date: string; time: string; customer: string | null; guests: number; leads: string[]; done: boolean }
/**
 * 每位员工当帮手跟过 / 要跟的场（assistant_chef 的派单）。取消的单不算。
 * done = 派对日期已经过了今天，或者是今天而且开席满一小时（和师傅那边"办了"同一个口径）。
 * 学徒出师看的就是 done 的台数（看 4 台 + 半独立 10 台，手册 2026-12-15）。
 */
async function loadHelping(supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>, staffNames: Map<string, string>, onlyStaffId?: string): Promise<Map<string, HelpRow[]>> {
  let q = supabase.from("order_staff_assignments").select("order_id, staff_member_id").eq("assignment_role", HELPER_ROLE).in("assignment_status", ACTIVE_ASSIGNMENT).limit(2000)
  if (onlyStaffId) q = q.eq("staff_member_id", onlyStaffId)
  const { data: rows } = await q
  const out = new Map<string, HelpRow[]>()
  const list = (rows ?? []) as Array<{ order_id: string; staff_member_id: string }>
  if (!list.length) return out
  const orderIds = Array.from(new Set(list.map((r) => r.order_id)))
  const [{ data: orders }, { data: leadRows }] = await Promise.all([
    supabase.from("orders").select("id, order_no, customer_name, event_start, guest_adult_count, guest_child_count, order_status").in("id", orderIds),
    supabase.from("order_staff_assignments").select("order_id, staff_member_id").in("order_id", orderIds).in("assignment_status", ACTIVE_ASSIGNMENT).neq("assignment_role", HELPER_ROLE),
  ])
  const orderById = new Map(((orders ?? []) as Array<{ id: string; order_no: string | null; customer_name: string | null; event_start: string | null; guest_adult_count: number | null; guest_child_count: number | null; order_status: string | null }>).map((o) => [o.id, o]))
  const leadsOf = new Map<string, string[]>()
  for (const l of (leadRows ?? []) as Array<{ order_id: string; staff_member_id: string }>) leadsOf.set(l.order_id, [...(leadsOf.get(l.order_id) ?? []), staffNames.get(l.staff_member_id) ?? "?"])
  const nowWall = ptNowWall()
  for (const r of list) {
    const o = orderById.get(r.order_id)
    if (!o || !o.event_start || o.order_status === "cancelled") continue
    const ended = new Date(Date.parse(o.event_start) + 60 * 60_000).toISOString().slice(0, 16)
    const row: HelpRow = {
      orderId: o.id,
      orderNo: o.order_no,
      date: o.event_start.slice(0, 10),
      time: o.event_start.slice(11, 16),
      customer: o.customer_name,
      guests: weightedHeads(o.guest_adult_count, o.guest_child_count),
      leads: leadsOf.get(o.id) ?? [],
      done: ended <= nowWall,
    }
    out.set(r.staff_member_id, [...(out.get(r.staff_member_id) ?? []), row])
  }
  for (const v of out.values()) v.sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time))
  return out
}

// ---- 后勤：按订单人头结 ----
const LOGI_ORDER_COLUMNS = "id, order_no, customer_name, event_start, guest_adult_count, guest_child_count, order_status, invoice_data"
const isLogistics = (s: Staff) => s.role === "logistics"
const logiStart = (s: Staff) => String(s.pay_start_date ?? s.created_at ?? "").slice(0, 10) || ptToday()
const logiRate = (s: Staff) => Math.max(0, Number(s.per_head_cents ?? 100))
/** Sunday that ends the Mon-Sun week containing ymd. */
const weekEndOf = (ymd: string) => {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 6)
  return d.toISOString().slice(0, 10)
}
const addDaysYmd = (ymd: string, n: number) => {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
/**
 * 她做的单（staff_order_pay 里有行、还没结）分成可结 / 还没办，外加没勾的候选单
 * （两周前到下周日）给老板勾。结过的（settlement_id 有值）不再出现。
 */
async function loadLogistics(supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>, s: Staff, today: string) {
  const startDate = logiStart(s)
  const until = addDaysYmd(weekEndOf(today), 7)
  const since = addDaysYmd(today, -14)
  const { data: marks } = await supabase.from("staff_order_pay").select("order_id, settlement_id").eq("staff_member_id", s.id).limit(10000)
  const unpaid = (marks ?? []).filter((m) => !m.settlement_id).map((m) => String(m.order_id))
  const paid = (marks ?? []).filter((m) => m.settlement_id).map((m) => String(m.order_id))
  // 候选单按日期窗口取；勾过的单不管多久以前都要带上（忘了结的不能丢）。
  const [{ data: windowOrders }, { data: markedOrders }] = await Promise.all([
    supabase.from("orders").select(LOGI_ORDER_COLUMNS).gte("event_start", since).lte("event_start", `${until}T23:59:59`).limit(2000),
    unpaid.length ? supabase.from("orders").select(LOGI_ORDER_COLUMNS).in("id", unpaid) : Promise.resolve({ data: [] as unknown[] }),
  ])
  const byId = new Map<string, LogisticsOrder>()
  for (const o of [...((windowOrders ?? []) as unknown as LogisticsOrder[]), ...((markedOrders ?? []) as unknown as LogisticsOrder[])]) byId.set(o.id, o)
  const perHeadCents = logiRate(s)
  const { open, upcoming, candidates } = logisticsLedgerRows([...byId.values()], { perHeadCents, todayYmd: today, sinceYmd: since, untilYmd: until, markedOrderIds: unpaid, paidOrderIds: paid })
  return { perHeadCents, startDate, open, upcoming, candidates }
}

/**
 * 一场派对的计钱要素，全部来自发票（和发票工具同一套判定）：
 *   大人/收费小孩/免费小孩 —— detailed 按 guests 行数；免费小孩以 under5 促销
 *   行为准（它才是"这个孩子没收钱"的账面记录），quick 模式同理。
 *   桌椅人头 —— 和装车单同一个数（lib/prep-bom.ts setupCountsOf）：勾了 tablesChairs 的
 *            客人 + 整桌的 tables_chairs 行；老单写在 partyWideAddons 里的算全场。
 *            2026-11-06 以前不数整桌行，快速模式、还没有名单的单师傅的桌椅钱是 $0
 *           （Yasmin 11-06 16 位，Gary；Matthew Katz 10-24 是老板手动改成 $60 的）。
 *   单租的椅子、桌子 —— folding_chairs / folding_tables 的件数（D-1106-03），按件给。
 *   里程 —— 发票 travelFee.distanceMiles（客户免不免路费不影响给师傅补）。
 *            2026-10-04 起这只是后备：师傅的里程按地址实量（lib/chef-drive-miles.ts），
 *            发票上客人路费手填时这个数是空的或被改过。
 */
function partyComp(o: OrderLite): { counts: HeadCounts; tableHeads: number; pieces: { chairs: number; tables: number }; miles: number | null } {
  const inv = (o.invoice_data ?? {}) as Record<string, unknown>
  // 人头的数法在 lib/party-heads.ts：结算、日历月份小结、看板每月服务人数同一口径。
  const { adults, kids, littles } = partyHeadCounts(o)
  const setup = setupCountsOf(inv as InvoiceLite)
  let tableHeads = setup.tcPersons
  if (!tableHeads) {
    const child = Number(inv.childCount ?? o.guest_child_count ?? 0) || 0
    const pwa = Array.isArray(inv.partyWideAddons) ? (inv.partyWideAddons as unknown[]) : []
    if (pwa.includes("tables_chairs")) tableHeads = adults + child
  }
  const pieces = { chairs: setup.chairsOnly, tables: setup.bareTables }
  const tf = (inv.travelFee ?? null) as Record<string, unknown> | null
  // distanceMiles 没填就是没填（null 别折成 0）：路费显示 "?" 提醒补里程，而不是假装 $0。
  const miles = tf && tf.distanceMiles != null && Number.isFinite(Number(tf.distanceMiles)) ? Number(tf.distanceMiles) : null
  return { counts: { adults, kids, littles }, tableHeads, pieces, miles }
}

/** One chef's shift on one order, with the pay/cash/settlement the ledger needs. */
function shiftOf(a: Assignment, o: OrderLite, team: Assignment[], staffById: Map<string, Staff>, cashReported: Map<string, number>, drive: Map<string, DriveMiles>, nowWall = ptNowWall()) {
  const s = staffById.get(a.staff_member_id)
  const endedAt = partyEndedAt(o)
  const guests = guestsOf(o)
  // 一口价（结算页定的，老板 2026-11-13「给易非 200 作为 helper 的工资」）：这场就给这个数，
  // 人头、桌椅、路费、加工费都不算；这个人也不参与平分，别的师傅照没有他时那样分。
  const fixed = a.pay_fixed_cents ?? null
  const sharing = team.filter((t) => t.pay_fixed_cents == null)
  const n = Math.max(1, sharing.length)
  const share = fixed != null ? 0 : (a.guest_share ?? Math.round(guests / n))
  // 派工上记了和平分不一样的人头（老板 2026-12-15 Steven / Sisi 26 / 15，lib/guest-share.ts）：
  // 人头、桌椅、加工费按这个比例拆，不再平分。frac = 这一位占几成；null = 平分（照旧 ÷ n）。
  const fracs = fixed != null ? null : shareFractions(sharing.map((t) => ({ id: t.id, guestShare: t.guest_share })), guests)
  const mineAt = sharing.findIndex((t) => t.id === a.id)
  const frac = fracs && mineAt >= 0 ? fracs[mineAt] : null
  const part = (x: number) => (frac != null ? x * frac : x / n)
  // 明细三件套。多位师傅同场：人头和桌椅按份平分，路费每人全额（各开各的车）。
  const comp = partyComp(o)
  // 特殊规则（发票按大人备料、工钱按小孩算）只改计钱的人头，不改发票。
  const counts = applyChefPayRule(comp.counts, o.chef_pay_rule)
  const onOrder = comp.tableHeads > 0 || comp.pieces.chairs > 0 || comp.pieces.tables > 0
  const hasTables = a.has_tables_override ?? onOrder
  // 订单上一件桌椅都没有、老板扳成"带了"：按全场人头算套餐。
  const tableHeads = hasTables ? (onOrder ? comp.tableHeads : guests) : 0
  const setupPieces = hasTables ? comp.pieces : { chairs: 0, tables: 0 }
  const heads = part(payableHeads(counts))
  const pay = a.pay_cents ?? (fixed != null ? fixed : s ? chefPayCentsFrac(rateOf(s), heads) : 0)
  const tables = a.tables_cents ?? (fixed != null ? 0 : Math.round(part(tableChairCents(tableHeads, setupPieces))))
  // 食材加工费：后勤备的料，每个成人 $1；2026-12-05 起的派对收费小孩再扣 $0.50（按派对日期，
  // 老板 12-05「以后」），免费小孩不扣；按发票上的人数，不受特殊人头规则影响，同场平分。
  const prepFee = a.prep_fee_cents ?? (fixed != null ? 0 : o.logi_prepped ? Math.round(part(prepFeeCentsOf(comp.counts, eventYmd(o.event_start)))) : 0)
  // 发票里程和按地址实量，取大的（老板 2026-10-23）：发票量少了师傅就吃亏——
  // John 10/23 Desert Hot Springs 发票 94 mi、实际约 101 mi。以前只在发票没量或
  // 不到 50 mi 时才实量（2026-10-04，Niko/Nasim West Hills 53.7 mi）。客户那头免不免
  // 路费都照给师傅。
  const measured = drive.get(o.id)
  const useMeasured = measured != null && (comp.miles == null || measured.miles > comp.miles)
  const miles = useMeasured ? measured.miles : comp.miles
  const milesSource = useMeasured ? measured.source : comp.miles != null ? "invoice" : null
  const travel = a.travel_cents ?? (fixed != null ? 0 : travelCompCents(miles))
  const cash = a.cash_collected_cents ?? cashReported.get(`${o.id}|${a.staff_member_id}`) ?? 0
  return {
    assignmentId: a.id,
    orderId: o.id,
    orderNo: o.order_no,
    date: eventYmd(o.event_start),
    eventStart: o.event_start,
    customer: o.customer_name,
    address: o.event_address,
    guests,
    share,
    // 折算人数（大人 1、收费小孩 0.5、免费 0，老板 2026-11-14）：页面上显示"N 人"用这个；
    // guests 仍是真实人数（桌椅按它算），share 是存档用的整数。
    heads: payableHeads(comp.counts),
    shareHeads: Math.round(part(payableHeads(comp.counts)) * 10) / 10,
    // 按人头比拆的场（见上面 frac）：这一位占几成（份额饼图用），和 "Steven 26 / Sisi 15"（页面上替掉"平分"）。
    ...(frac != null
      ? { shareFrac: frac, split: shareSplitText(sharing.map((t) => ({ id: t.id, guestShare: t.guest_share, name: staffById.get(t.staff_member_id) ? nameOf(staffById.get(t.staff_member_id)!) : "?" })), guests) }
      : {}),
    team: team.map((t) => ({ id: t.staff_member_id, name: staffById.get(t.staff_member_id) ? nameOf(staffById.get(t.staff_member_id)!) : "?", ...(t.pay_fixed_cents != null ? { fixed: true } : {}) })),
    payCents: pay,
    payFixedCents: fixed,
    tablesCents: tables,
    travelCents: travel,
    prepFeeCents: prepFee,
    counts,
    chefRule: o.chef_pay_rule ? { ...o.chef_pay_rule, label: describeChefPayRule(o.chef_pay_rule) } : null,
    tableHeads,
    setupPieces,
    hasTables,
    miles,
    milesSource,
    cashCents: cash,
    cashSource: a.cash_collected_cents != null ? "manual" : cashReported.has(`${o.id}|${a.staff_member_id}`) ? "chef_sheet" : "none",
    // 派对办完之前不知道尾款怎么收，所以这场先不进结算。
    partyOver: endedAt != null && endedAt <= nowWall,
    method: a.settlement_method ?? null,
    cardGrossCents: a.card_gross_cents ?? 0,
    cardFeeCents: a.card_fee_cents ?? 0,
    cardTipCents: a.card_tip_cents ?? 0,
    cashTipCents: a.cash_tip_cents ?? 0,
    settlementRef: a.settlement_ref ?? null,
    settlementNote: a.settlement_note ?? null,
    // 工钱提前结过就不再欠了，这场剩下的只有小费和代收。
    paySettledAt: a.pay_settled_at,
    paySettledCents: a.pay_settled_cents ?? 0,
    settledAt: a.settled_at,
    status: a.assignment_status,
    orderStatus: o.order_status,
    balanceDueCents: o.balance_due_cents,
    // v1 (through 2026-10-05): card payments carry the 4% fee. v2 "by method"
    // (D-1006-05): a card payment carries the party's sales tax and Stripe's
    // processing instead - the statement labels its lines by this.
    pricingTerms: termsOfOrder(o),
  }
}

export async function GET(request: NextRequest) {
  const actor = await resolveAdminActor(request)
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  const supabase = createServerSupabaseClient()
  if (!supabase) return NextResponse.json({ error: "supabase not configured" }, { status: 500 })

  // 订单弹窗的"备货负责人"：这一单勾给了哪位后勤，结过没有。
  const logiOrder = request.nextUrl.searchParams.get("logi_order")
  if (logiOrder) {
    if (!/^[0-9a-f-]{36}$/i.test(logiOrder)) return NextResponse.json({ error: "bad order id" }, { status: 400 })
    const { data: marks } = await supabase.from("staff_order_pay").select("staff_member_id, settlement_id").eq("order_id", logiOrder)
    const { data: noteRow } = await supabase.from("orders").select("prep_note, difficulty_score, difficulty_note, difficulty_source, difficulty_by, difficulty_at").eq("id", logiOrder).maybeSingle()
    const nr = (noteRow ?? {}) as Record<string, unknown>
    return NextResponse.json({
      ok: true,
      owners: (marks ?? []).map((m) => ({ staffId: String(m.staff_member_id), settled: !!m.settlement_id })),
      prepNote: (nr.prep_note as string | null) ?? "",
      difficulty: { score: (nr.difficulty_score as number | null) ?? null, note: (nr.difficulty_note as string | null) ?? null, source: (nr.difficulty_source as string | null) ?? null, by: (nr.difficulty_by as string | null) ?? null, at: (nr.difficulty_at as string | null) ?? null },
    })
  }

  const fileId = request.nextUrl.searchParams.get("file")
  if (fileId) {
    const { data: f } = await supabase.from("chef_files").select("storage_path, kind").eq("id", fileId).maybeSingle()
    if (!f?.storage_path) return NextResponse.json({ error: "not found" }, { status: 404 })
    if (!can(actor, "chef_sensitive") && !MEDIA_KINDS.has(String(f.kind))) return NextResponse.json({ error: "没有权限看这个文件" }, { status: 403 })
    const { data: signed } = await supabase.storage.from(BUCKET).createSignedUrl(f.storage_path, 3600)
    if (!signed?.signedUrl) return NextResponse.json({ error: "sign failed" }, { status: 500 })
    // JSON, not a redirect: the browser fetches with the key header and opens the URL itself.
    return NextResponse.json({ ok: true, url: signed.signedUrl })
  }

  const world = await loadWorld(supabase)
  const staffById = new Map(world.staff.map((s) => [s.id, s]))
  const byOrder = new Map<string, Assignment[]>()
  for (const a of world.assignments) (byOrder.get(a.order_id) ?? byOrder.set(a.order_id, []).get(a.order_id)!).push(a)
  const today = ptToday()

  const id = request.nextUrl.searchParams.get("id")
  if (id) {
    const chef = staffById.get(id)
    if (!chef) return NextResponse.json({ error: "not found" }, { status: 404 })
    const shifts = world.assignments
      .filter((a) => a.staff_member_id === id && world.orderMap.has(a.order_id))
      .map((a) => shiftOf(a, world.orderMap.get(a.order_id)!, byOrder.get(a.order_id) ?? [a], staffById, world.cashReported, world.drive))
      .sort((x, y) => (y.date || "").localeCompare(x.date || ""))
    const [{ data: performance }, { data: files }, { data: settlements }, { data: assetRows }, { data: reviewRows }] = await Promise.all([
      supabase.from("chef_performance").select("*").eq("staff_member_id", id).order("event_date", { ascending: false }).limit(300),
      supabase.from("chef_files").select("id, order_id, kind, title, content_type, bytes, amount_cents, status, approved_at, settled_at, note, uploaded_by, created_at").eq("staff_member_id", id).order("created_at", { ascending: false }).limit(300),
      supabase.from("chef_settlements").select("id, status, period_start, period_end, shifts, pay_cents, reimb_cents, cash_cents, tip_cents, tables_cents, travel_cents, review_cents, token, net_cents, method, note, created_by, created_at, settled_at").eq("staff_member_id", id).neq("status", "void").order("created_at", { ascending: false }).limit(60),
      supabase.from("staff_assets").select("id, item_key, label, qty, size, issued_on, returned_on, condition, unit_cost_cents, note, created_by").eq("staff_member_id", id).order("issued_on", { ascending: false }).limit(200),
      supabase.from("chef_review_bonuses").select("id, platform, review_date, reviewer, has_photo, excerpt, url, review_id, cents, settlement_id, settled_at, created_at").eq("staff_member_id", id).order("review_date", { ascending: false }).limit(120),
    ])
    const assets = (assetRows ?? []).map((a) => ({ ...a, label: assetLabel(String(a.item_key), String(a.label ?? "")) }))
    // 当帮手跟过的台（不是敏感信息，坐席也能看）
    const helping = (await loadHelping(supabase, new Map(world.staff.map((s) => [s.id, nameOf(s)])), id)).get(id) ?? []
    if (!can(actor, "chef_sensitive")) {
      // 工服在谁手上不是敏感信息，采购价才是。
      const assetsSafe = assets.map((a) => ({ ...a, unit_cost_cents: null }))
      return NextResponse.json({ ok: true, chef: publicStaff(chef), shifts: shifts.map(hideShiftMoney), performance: performance ?? [], files: (files ?? []).filter((f) => MEDIA_KINDS.has(String(f.kind))), settlements: [], assets: assetsSafe, reviews: [], helping, today, sensitive: false })
    }
    const logistics = isLogistics(chef) ? await loadLogistics(supabase, chef, today) : undefined
    // 发出去还没结清的那张对账单（老板 2026-11-09：先发对账单，师傅口头确认、交钱，再结清）。
    const draft = (settlements ?? []).find((s) => s.status === "draft") ?? null
    return NextResponse.json({ ok: true, chef, shifts, performance: performance ?? [], files: files ?? [], settlements: (settlements ?? []).filter((s) => s.status !== "draft"), draft, assets, reviews: reviewRows ?? [], logistics, helping, today, sensitive: true })
  }

  // List: everything the 名单 table and the nav badge need.
  const ids = world.staff.map((s) => s.id)
  const [{ data: perfRows }, { data: pendingFiles }] = await Promise.all([
    ids.length ? supabase.from("chef_performance").select("staff_member_id, review, late_minutes").in("staff_member_id", ids).limit(5000) : { data: [] },
    ids.length ? supabase.from("chef_files").select("staff_member_id, amount_cents").eq("kind", "receipt").eq("status", "pending").in("staff_member_id", ids) : { data: [] },
  ])
  const helpBy = await loadHelping(supabase, new Map(world.staff.map((s) => [s.id, nameOf(s)])))
  const logiBy = new Map<string, { openCents: number; openParties: number; openHeads: number }>()
  if (can(actor, "chef_sensitive")) {
    for (const s of world.staff.filter(isLogistics)) {
      const l = await loadLogistics(supabase, s, today)
      logiBy.set(s.id, { openCents: sumCents(l.open), openParties: l.open.length, openHeads: sumHeads(l.open) })
    }
  }
  const chefs = world.staff.map((s) => {
    const mine = world.assignments.filter((a) => a.staff_member_id === s.id && world.orderMap.has(a.order_id))
    const shifts = mine.map((a) => shiftOf(a, world.orderMap.get(a.order_id)!, byOrder.get(a.order_id) ?? [a], staffById, world.cashReported, world.drive))
    // 名单上的结余也只认"办完了 + 确认过尾款怎么收的"那些场，不然派单当天
    // 就会写着欠他多少，而那时候钱进谁口袋还不知道。
    const live = shifts.filter((x) => !x.settledAt && x.orderStatus !== "cancelled")
    const open = live.filter((x) => x.partyOver && !!x.method)
    const awaiting = live.filter((x) => x.partyOver && !x.method)
    const pf = (perfRows ?? []).filter((r) => r.staff_member_id === s.id)
    const pend = (pendingFiles ?? []).filter((f) => f.staff_member_id === s.id)
    const docs = docState(s, today)
    const approvedReimb = 0 // summed in detail; list shows receipts pending only
    return {
      id: s.id,
      name: nameOf(s),
      phone: s.phone ?? null,
      status: s.status,
      role: roleOf(typeof s.role === "string" ? s.role : null),
      logi: logiBy.get(s.id) ?? null,
      // 当帮手：已经跟完的台数 / 接下来要跟的
      helpDone: (helpBy.get(s.id) ?? []).filter((h) => h.done).length,
      helpUpcoming: (helpBy.get(s.id) ?? []).filter((h) => !h.done).length,
      rate: rateOf(s),
      skills: (s.skills as string[]) ?? [],
      areas: (s.areas as string[]) ?? [],
      billing_cycle: s.billing_cycle,
      last_settled_at: s.last_settled_at ?? null,
      shifts,
      good: pf.filter((r) => r.review === "good").length,
      bad: pf.filter((r) => r.review === "bad").length,
      late: pf.filter((r) => (r.late_minutes ?? 0) > 0).length,
      perfCount: pf.length,
      openShifts: open.length,
      awaitingMethod: awaiting.length,
      openPayCents: open.reduce((a, x) => a + (x.paySettledAt ? 0 : x.payCents), 0),
      openCashCents: open.reduce((a, x) => a + x.cashCents, 0),
      openTipCents: open.reduce((a, x) => a + x.cardTipCents, 0),
      approvedReimbCents: approvedReimb,
      pendingReceipts: pend.length,
      pendingReceiptCents: pend.reduce((a, f) => a + (f.amount_cents ?? 0), 0),
      doc: docs,
      taxMissing: taxMissing(s),
    }
  })
  const assignments: Record<string, Array<{ assignmentId: string; staffId: string; name: string; share: number | null }>> = {}
  for (const [orderId, list] of byOrder) {
    assignments[orderId] = list.map((a) => ({ assignmentId: a.id, staffId: a.staff_member_id, name: staffById.get(a.staff_member_id) ? nameOf(staffById.get(a.staff_member_id)!) : "?", share: a.guest_share }))
  }
  if (!can(actor, "chef_sensitive")) {
    const safe = chefs.map((c) => ({ ...c, logi: null, rate: null, billing_cycle: "", last_settled_at: null, shifts: c.shifts.map(hideShiftMoney), openPayCents: 0, openCashCents: 0, openTipCents: 0, approvedReimbCents: 0, pendingReceipts: 0, pendingReceiptCents: 0, doc: { ...c.doc, level: "ok" as const, label: "" }, taxMissing: false }))
    return NextResponse.json({ ok: true, chefs: safe, assignments, alertsCount: 0, today, sensitive: false })
  }
  const alertsCount = chefs.reduce((n, c) => n + c.pendingReceipts + (c.status === "active" && c.doc.level === "bad" ? 1 : 0) + (c.status === "active" && c.taxMissing ? 1 : 0), 0)
  return NextResponse.json({ ok: true, chefs, assignments, alertsCount, today })
}

/**
 * 把这单上"师傅代收现金"时手工登记的现金尾款撤掉：老板先点了现金、后来发现客人其实
 * 刷了卡（或者点错了改回待确认）。不撤的话订单上钱记了两遍，刷卡那笔还会被整笔算成
 * 小费（Faith Tucker 2026-10-11）。只动 chef_settlement 这条路记的 manual_final_cash_*。
 */
async function voidManualCashFinal(supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>, orderId: string, actorAlias: string, reason: string): Promise<number> {
  const { data: rows } = await supabase.from("payments").select("id, amount_cents, external_payment_id").eq("order_id", orderId).eq("type", "final").eq("status", "paid").like("external_payment_id", "manual_final_cash_%")
  const list = (rows ?? []) as Array<{ id: string; amount_cents: number | null; external_payment_id: string | null }>
  const sum = list.reduce((n, r) => n + (r.amount_cents ?? 0), 0)
  if (!list.length || sum <= 0) return 0
  const { data: ord } = await supabase.from("orders").select("quoted_total_cents, amount_paid_total_cents, non_deposit_paid_total_cents, deposit_paid_total_cents").eq("id", orderId).maybeSingle()
  if (!ord) return 0
  const { error: e1 } = await supabase.from("payments").delete().in("id", list.map((r) => r.id))
  if (e1) throw e1
  const nonDeposit = Math.max(0, Number(ord.non_deposit_paid_total_cents ?? 0) - sum)
  const paid = Math.max(0, Number(ord.amount_paid_total_cents ?? 0) - sum)
  const balance = Math.max(0, Number(ord.quoted_total_cents ?? 0) - Number(ord.deposit_paid_total_cents ?? 0) - nonDeposit)
  const { error: e2 } = await supabase.from("orders").update({ amount_paid_total_cents: paid, non_deposit_paid_total_cents: nonDeposit, balance_due_cents: balance, updated_at: new Date().toISOString() }).eq("id", orderId)
  if (e2) throw e2
  await supabase.from("order_events").insert({ order_id: orderId, actor: `admin:${actorAlias}`, action: "final_payment_voided", metadata: { reason, amount_cents: sum, removed: list.map((r) => r.external_payment_id) } })
  return sum
}

// ---------------------------------------------------------------- writes

const PARTY_COLUMNS = "id, order_no, customer_name, event_start, event_address, source_metadata, order_status"

/**
 * 换下来的师傅：收到过备料单的发短信、链接作废，并各记一条 chef_removed_notified。
 * 派单本身已经写完才走到这里，所以这一步出什么错都不往外抛，只在返回里说谁没通知到。
 */
async function tellRemovedChefs(
  supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>,
  orderId: string,
  removedIds: string[],
  actor: string,
  dryRun: boolean,
): Promise<ChefNoticeResult[]> {
  if (!removedIds.length) return []
  try {
    const { data: party } = await supabase.from("orders").select(PARTY_COLUMNS).eq("id", orderId).maybeSingle()
    if (!party) return []
    // 订单已经取消（退款那条路、手改库）而派工还挂着：撤人时说的是「取消了」，不是「改给别人了」。
    const reason = (party as { order_status?: string | null }).order_status === "cancelled" ? "cancelled" : "reassigned"
    const results = await notifyRemovedChefs(supabase, { order: party as unknown as PartyRef, staffIds: removedIds, reason, dryRun })
    if (!dryRun) await logChefNotices(supabase, orderId, actor, reason, results)
    return results
  } catch (e) {
    console.error("[admin/chefs] removed-chef notice failed", e instanceof Error ? e.message : e)
    return []
  }
}

/**
 * 份额页 / 日历地图的「通知改动」（老板 2026-12-24「调排班导致发的短信太多，让这个厨师变得很混乱」）：
 * 一批单子一起算，每位师傅只收一条短信——新加的单带备料单链接，换下的单说不用去、旧链接作废。
 * 和 notify_changes 做的是同几件事（staleHolders 撤链接、sendSheetsToNewTeam 发新的），只是备料单
 * 先只生成链接不发短信（发票应用 sendSms:false），最后按人拼成一条再发；发成了链接记 twilio，没发成记
 * failed（收件箱照旧能看到没送到的）。派单已经写完才走到这里，出什么错都只在返回里说。
 */
async function notifyBatch(
  supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>,
  orderIds: string[],
  actor: string,
): Promise<string[]> {
  const ids = Array.from(new Set(orderIds.filter(isUuid))).slice(0, 60)
  if (!ids.length) return []
  const [{ data: parties }, { data: teamRows }, { data: linkRows }] = await Promise.all([
    supabase.from("orders").select(PARTY_COLUMNS).in("id", ids),
    supabase.from("order_staff_assignments").select("order_id, staff_member_id").in("order_id", ids).in("assignment_status", ACTIVE_ASSIGNMENT),
    supabase.from("chef_sheet_links").select("order_id, staff_member_id, sent_via, first_opened_at, revoked_at, stale").in("order_id", ids),
  ])
  type Party = PartyRef & { order_status?: string | null }
  type OffRef = { orderId: string; reason: "reassigned" | "cancelled"; result: ChefNoticeResult }
  type ChefBatch = { name: string; phone: string | null; added: BatchAdded[]; off: BatchOff[]; addedOrders: string[]; offRefs: OffRef[] }
  const chefs = new Map<string, ChefBatch>()
  const chefOf = (id: string, name: string, phone: string | null): ChefBatch => {
    const c = chefs.get(id) ?? { name, phone, added: [], off: [], addedOrders: [], offRefs: [] }
    if (!c.phone && phone) c.phone = phone
    chefs.set(id, c)
    return c
  }
  const quietOff: OffRef[] = []
  const problems: string[] = []
  const perOrder = new Map<string, { removed: string[]; sheets: string[] }>()
  for (const party of (parties ?? []) as unknown as Party[]) {
    const team = Array.from(new Set(((teamRows ?? []) as Array<{ order_id: string; staff_member_id: string }>).filter((a) => a.order_id === party.id).map((a) => String(a.staff_member_id))))
    const links = ((linkRows ?? []) as Array<SheetLink & { order_id: string }>).filter((l) => l.order_id === party.id)
    const reason = party.order_status === "cancelled" ? "cancelled" : "reassigned"
    const offIds = staleHolders(team, links)
    // 撤链接照常在 notifyRemovedChefs 里做；它要发的那句先收着不发，最后拼进各人的一条里。
    const results = offIds.length
      ? await notifyRemovedChefs(supabase, { order: party, staffIds: offIds, reason, send: async () => ({ ok: true, sid: "batch", status: "queued" }) })
      : []
    for (const r of results) {
      if (!r.text || r.skipped || r.error) {
        quietOff.push({ orderId: party.id, reason, result: r })
        continue
      }
      const c = chefOf(r.staffId, r.name, r.phone)
      c.off.push({ party, cancelled: reason === "cancelled", hadSheet: r.hadSheet })
      c.offRefs.push({ orderId: party.id, reason, result: { ...r, texted: false, sid: undefined } })
    }
    const urls = new Map<string, string>()
    const sent = await sendSheetsToNewTeam(supabase, {
      orderId: party.id,
      team,
      sentBy: "workbench:notify",
      send: async (x) => {
        const r = await sendSheetViaInvoice({ ...x, sendSms: false })
        if (!r.ok) return { ok: false, error: r.error, code: r.code ?? null }
        urls.set(x.staffMemberId, r.url)
        return { ok: true, url: r.url, sms: { delivered: true } }
      },
    })
    for (const s of sent) {
      const url = urls.get(s.staffId)
      if (s.sent && url) {
        const c = chefOf(s.staffId, s.name, null)
        c.added.push({ party, url })
        c.addedOrders.push(party.id)
      } else {
        problems.push(`${s.name}：${partyLabelZh(party)} 的备料单没生成（${sheetSendErrorZh(s.error)}），没发`)
      }
    }
    perOrder.set(party.id, { removed: results.map((r) => r.staffId), sheets: sent.filter((s) => s.sent).map((s) => s.staffId) })
  }

  const noPhone = Array.from(chefs.entries()).filter(([, c]) => !c.phone).map(([id]) => id)
  if (noPhone.length) {
    const { data: rows } = await supabase.from("staff_members").select("id, phone").in("id", noPhone)
    for (const r of (rows ?? []) as Array<{ id: string; phone: string | null }>) {
      const c = chefs.get(r.id)
      if (c) c.phone = toE164(r.phone)
    }
  }

  const lines: string[] = []
  const nowIso = new Date().toISOString()
  for (const [staffId, c] of chefs) {
    if (!c.added.length && !c.off.length) continue
    const body = batchNoticeText(c.added, c.off)
    let res: { ok: true; sid: string } | { ok: false; error: string }
    if (!c.phone) res = { ok: false, error: "staff_has_no_phone" }
    else {
      try {
        const r = await sendSms(c.phone, body)
        res = r.ok ? { ok: true, sid: r.sid } : { ok: false, error: r.error }
      } catch (e) {
        res = { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
    for (const ref of c.offRefs) {
      ref.result.text = body
      ref.result.texted = res.ok
      if (res.ok) ref.result.sid = res.sid
      else ref.result.error = res.error
    }
    for (const orderId of c.addedOrders) {
      await supabase
        .from("chef_sheet_links")
        .update({ sent_via: res.ok ? "twilio" : "failed", updated_at: nowIso })
        .eq("order_id", orderId)
        .eq("staff_member_id", staffId)
        .is("revoked_at", null)
    }
    const what = [c.added.length ? `新加 ${c.added.length} 单` : "", c.off.length ? `不用去 ${c.off.length} 单` : ""].filter(Boolean).join("、")
    lines.push(res.ok ? `${c.name}：发了一条（${what}）` : `${c.name}：没发出去（${res.error === "staff_has_no_phone" ? "没存手机号" : res.error}），${what}要另外告诉他`)
  }

  const allOff = [...quietOff, ...Array.from(chefs.values()).flatMap((c) => c.offRefs)]
  for (const orderId of new Set(allOff.map((r) => r.orderId))) {
    for (const reason of ["reassigned", "cancelled"] as const) {
      const rs = allOff.filter((r) => r.orderId === orderId && r.reason === reason).map((r) => r.result)
      if (rs.length) await logChefNotices(supabase, orderId, actor, reason, rs)
    }
  }
  const events = Array.from(perOrder.entries())
    .filter(([, v]) => v.removed.length || v.sheets.length)
    .map(([orderId, v]) => ({ order_id: orderId, actor, action: "chef_changes_notified", metadata: { removed: v.removed, sheets: v.sheets, batch: true } }))
  if (events.length) await supabase.from("order_events").insert(events)
  return [...lines, ...problems]
}

type SheetIssue = { code?: string; message?: string; messageZh?: string }
type InvoiceSheetReply =
  | { ok: true; url: string; expiresAt?: string; resent?: boolean; sms?: { delivered?: boolean; error?: string } }
  | { ok: false; status: number; error: string; code?: string; blocking?: SheetIssue[] }

/**
 * 叫发票应用发一份备料单（POST /api/chef-sheet/send）。真正干活的是发票应用（它才有发票快照、
 * 令牌和 213 线），这里只转发。发票应用说订单缺东西（order_lint，D-1017-02）或派工不够
 * （staffing_lint）时不发，把缺什么带回来（409）；看过了还要发 = force。连不上、502/504 也算
 * 没发成，带着原话回来（Cloudflare 会把 5xx 换成它自己的错误页，理由就丢了）。
 */
async function sendSheetViaInvoice(input: { orderNo: string; staffMemberId: string; note?: string; sendSms: boolean; sentBy: string; force?: boolean; skipReview?: boolean; skipReviewWhy?: string }): Promise<InvoiceSheetReply> {
  type SheetResp = {
    ok?: boolean
    url?: string
    expiresAt?: string
    resent?: boolean
    error?: string
    message?: string
    blocking?: SheetIssue[]
    lint?: Array<SheetIssue & { severity?: string }>
    sms?: { delivered?: boolean; error?: string }
  }
  try {
    const res = await fetch(`${INVOICE_APP_ORIGIN}/api/chef-sheet/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({
        orderNo: input.orderNo,
        staffMemberId: input.staffMemberId,
        note: input.note || undefined,
        sendSms: input.sendSms,
        sentBy: input.sentBy,
        ...(input.force ? { force: true } : {}),
        // 审查者（2026-11-12）：desk 的 --skip-review，只放过「没审查」这一条，原因记在订单上。
        ...(input.skipReview ? { skipReview: true, skipReviewWhy: input.skipReviewWhy || undefined } : {}),
      }),
    })
    const payload = (await res.json().catch(() => ({}))) as SheetResp
    if (res.status === 409 && (payload.error === "order_lint" || payload.blocking || payload.lint)) {
      const missing = [...(payload.blocking ?? []), ...(payload.lint ?? []).filter((x) => x.severity === "blocking")]
      return {
        ok: false,
        status: 409,
        error: `备料单没发：${missing.map((x) => x.messageZh || x.message).join("；") || payload.message || payload.error}。改好发票再发，或确认后 force 发。`,
        code: payload.error === "order_lint" ? "order_lint" : "staffing_lint",
        blocking: missing,
      }
    }
    if (!res.ok || !payload.ok || !payload.url) return { ok: false, status: 400, error: payload.error ?? `发票工具返回 ${res.status}` }
    return { ok: true, url: payload.url, expiresAt: payload.expiresAt, resent: payload.resent, sms: payload.sms }
  } catch (e) {
    return { ok: false, status: 400, error: e instanceof Error ? e.message : "连不上发票工具" }
  }
}

/** The new team's sheets go out through the invoice app, as a person's 发备料单 would. */
const sendForTeam = async (x: SheetSendInput): Promise<SheetSendResult> => {
  const r = await sendSheetViaInvoice(x)
  return r.ok ? { ok: true, url: r.url, resent: r.resent, sms: r.sms ?? null } : { ok: false, error: r.error, code: r.code ?? null }
}
const sendNothing = async (): Promise<SheetSendResult> => ({ ok: false, error: "dry_run" })

type Body = Record<string, unknown> & { action?: string }
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v)
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "")
const int = (v: unknown, fallback = 0) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : fallback)
const dateOrNull = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)
const OWNER_ACTIONS = new Set(["update_profile", "update_docs", "settle", "unsettle", "approve_receipt", "reject_receipt", "delete_file", "delete_perf", "set_cash", "archive", "delete_chef", "issue_assets", "return_asset", "delete_asset", "set_settlement", "card_lookup", "recompute_gratuity", "add_adjustment", "set_tables", "add_review", "delete_review", "settle_reviews", "settle_logistics", "mark_logistics", "set_logistics_owner", "set_prep_note", "set_dispatch_plan", "set_difficulty", "set_outsourced", "set_apprentices"])

/** What an outsourced order answers to an assign / a prep-sheet send (409, code "outsourced"). */
const OUTSOURCED_REFUSAL = "这单外包给合作公司了，我们不派师傅、不发备料单。要自己做，先在当天的派单地图里点「改回直营」。"
/** The order is outsourced (lib/outsourced.ts). A read that fails counts as not: the guard must never stop our own parties. */
async function orderOutsourced(supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>, orderId: string): Promise<boolean> {
  const { data } = await supabase.from("orders").select("dispatch_plan").eq("id", orderId).maybeSingle()
  return isOutsourced(data as { dispatch_plan?: unknown } | null)
}

export async function POST(request: NextRequest) {
  const actor = await resolveAdminActor(request)
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  const supabase = createServerSupabaseClient()
  if (!supabase) return NextResponse.json({ error: "supabase not configured" }, { status: 500 })
  let body: Body
  try {
    body = (await request.json()) as Body
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 })
  }
  const action = String(body.action ?? "")
  if (OWNER_ACTIONS.has(action) && actor.role !== "owner") return NextResponse.json({ error: "只有老板能改工价、证件、结算" }, { status: 403 })
  const now = new Date().toISOString()

  try {
    switch (action) {
      case "create": {
        const name = str(body.name, 80)
        if (!name) return NextResponse.json({ error: "name required" }, { status: 400 })
        const logi = body.role === "logistics"
        const { data, error } = await supabase
          .from("staff_members")
          .insert({
            full_name: name,
            display_name: name,
            // The column's check constraint allows employee / contractor_individual / freelancer / other;
            // "contractor" (the old default) made every create fail with a 500.
            staff_type: str(body.staff_type, 30) || "contractor_individual",
            role: logi ? "logistics" : roleOf(str(body.role, 20)),
            // 后勤从这天起的单开始算人头；不填就是今天。
            pay_start_date: logi ? dateOrNull(body.pay_start_date) ?? ptToday() : null,
            status: "active",
            phone: str(body.phone, 30) || null,
            email: str(body.email, 120) || null,
            wechat: str(body.wechat, 60) || null,
            base_pay_cents: logi ? 0 : int(body.base_pay_cents, 0),
            head_from: logi ? 0 : int(body.head_from, 16),
            per_head_cents: int(body.per_head_cents, logi ? 100 : 0),
            skills: Array.isArray(body.skills) ? body.skills.map((x) => str(x, 40)).filter(Boolean).slice(0, 20) : [],
            areas: Array.isArray(body.areas) ? body.areas.map((x) => str(x, 20)).filter(Boolean).slice(0, 10) : [],
            billing_cycle: str(body.billing_cycle, 20) || "weekly",
            // 后勤不上派单名单（日历排班、订单派单都认 is_bookable）。
            is_bookable: !logi,
            allow_customer_request: false,
          })
          .select("id")
          .single()
        if (error) throw error
        return NextResponse.json({ ok: true, id: data.id })
      }
      case "update_profile": {
        if (!isUuid(body.id)) return NextResponse.json({ error: "id required" }, { status: 400 })
        const f = (body.fields ?? {}) as Record<string, unknown>
        const patch: Record<string, unknown> = { updated_at: now }
        // Two names since 2026-11-01: the one the team uses, and the real one a
        // gated community asks for. Saving the short name used to overwrite it.
        if ("display_name" in f) patch.display_name = str(f.display_name, 80) || null
        if ("full_name" in f) patch.full_name = str(f.full_name, 80) || null
        if ("phone" in f) patch.phone = str(f.phone, 30) || null
        if ("email" in f) patch.email = str(f.email, 120) || null
        if ("wechat" in f) patch.wechat = str(f.wechat, 60) || null
        if ("notes" in f) patch.notes = str(f.notes, 2000) || null
        if ("base_pay_cents" in f) patch.base_pay_cents = Math.max(0, int(f.base_pay_cents))
        if ("head_from" in f) patch.head_from = Math.max(0, int(f.head_from, 16))
        if ("per_head_cents" in f) patch.per_head_cents = Math.max(0, int(f.per_head_cents))
        if ("skills" in f) patch.skills = Array.isArray(f.skills) ? f.skills.map((x) => str(x, 40)).filter(Boolean).slice(0, 20) : []
        if ("areas" in f) patch.areas = Array.isArray(f.areas) ? f.areas.map((x) => str(x, 20)).filter(Boolean).slice(0, 10) : []
        if ("billing_cycle" in f) patch.billing_cycle = str(f.billing_cycle, 20) || "weekly"
        if ("status" in f && ["active", "inactive"].includes(String(f.status))) patch.status = String(f.status)
        if ("is_bookable" in f) patch.is_bookable = Boolean(f.is_bookable)
        if ("role" in f && (STAFF_ROLES as readonly string[]).includes(String(f.role))) {
          patch.role = String(f.role)
          patch.is_bookable = f.role !== "logistics"
        }
        if ("pay_start_date" in f) patch.pay_start_date = dateOrNull(f.pay_start_date)
        const { error } = await supabase.from("staff_members").update(patch).eq("id", body.id)
        if (error) throw error
        return NextResponse.json({ ok: true })
      }
      case "update_docs": {
        if (!isUuid(body.id)) return NextResponse.json({ error: "id required" }, { status: 400 })
        const f = (body.fields ?? {}) as Record<string, unknown>
        const last4 = (v: unknown) => {
          const d = str(v, 40).replace(/[^0-9A-Za-z]/g, "")
          return d ? d.slice(-4) : null
        }
        const patch: Record<string, unknown> = { updated_at: now }
        if ("food_handler_no" in f) patch.food_handler_no = str(f.food_handler_no, 60) || null
        if ("food_handler_exp" in f) patch.food_handler_exp = dateOrNull(f.food_handler_exp)
        if ("id_type" in f) patch.id_type = str(f.id_type, 40) || null
        if ("id_last4" in f) patch.id_last4 = last4(f.id_last4)
        if ("id_exp" in f) patch.id_exp = dateOrNull(f.id_exp)
        if ("tax_form" in f) patch.tax_form = str(f.tax_form, 20) || null
        if ("tax_legal_name" in f) patch.tax_legal_name = str(f.tax_legal_name, 120) || null
        if ("tax_id_last4" in f) patch.tax_id_last4 = last4(f.tax_id_last4)
        if ("tax_address" in f) patch.tax_address = str(f.tax_address, 300) || null
        const { error } = await supabase.from("staff_members").update(patch).eq("id", body.id)
        if (error) throw error
        return NextResponse.json({ ok: true })
      }
      case "add_perf": {
        if (!isUuid(body.id)) return NextResponse.json({ error: "id required" }, { status: 400 })
        const date = dateOrNull(body.event_date)
        if (!date) return NextResponse.json({ error: "event_date required" }, { status: 400 })
        const review = body.review === "good" || body.review === "bad" ? body.review : null
        const { error } = await supabase.from("chef_performance").insert({
          staff_member_id: body.id,
          order_id: isUuid(body.order_id) ? body.order_id : null,
          event_date: date,
          customer_label: str(body.customer_label, 120) || null,
          review,
          comment: str(body.comment, 1000) || null,
          late_minutes: Math.max(0, int(body.late_minutes, 0)),
          source: "manual",
          created_by: actor.alias,
        })
        if (error) throw error
        return NextResponse.json({ ok: true })
      }
      case "delete_perf": {
        if (!isUuid(body.perfId)) return NextResponse.json({ error: "perfId required" }, { status: 400 })
        const { error } = await supabase.from("chef_performance").delete().eq("id", body.perfId)
        if (error) throw error
        return NextResponse.json({ ok: true })
      }
      case "assign": {
        // Replace the team on one order. Head count is split evenly; every
        // active assignment gets its share recomputed (改人数后自动重分 is
        // done at read time when guest_share is null, so we clear it here).
        if (!isUuid(body.order_id)) return NextResponse.json({ error: "order_id required" }, { status: 400 })
        const want = (Array.isArray(body.staff_member_ids) ? body.staff_member_ids : []).filter(isUuid)
        // 外包单不派人（撤人照常可以）。
        if (want.length && (await orderOutsourced(supabase, body.order_id))) return NextResponse.json({ error: OUTSOURCED_REFUSAL, code: "outsourced" }, { status: 409 })
        const { data: allRows } = await supabase.from("order_staff_assignments").select("id, staff_member_id, assignment_status, assignment_role").eq("order_id", body.order_id).in("assignment_status", ACTIVE_ASSIGNMENT)
        // 帮手那几行不归这里管；但被派成师傅的人不能同时还是这单的帮手。
        const existing = (allRows ?? []).filter((a) => a.assignment_role !== HELPER_ROLE)
        const helperClash = (allRows ?? []).filter((a) => a.assignment_role === HELPER_ROLE && want.includes(a.staff_member_id))
        const have = new Set((existing ?? []).map((a) => a.staff_member_id))
        const toCancel = (existing ?? []).filter((a) => !want.includes(a.staff_member_id))
        const toAdd = want.filter((sid) => !have.has(sid))
        // 真被换下来的人：不在新名单里，也不是这单还留着的帮手。
        const removedIds = chefsRemovedByAssign(allRows ?? [], want)
        // Who the new team's sheets are sent as: the desk's dispatch apply, or the workbench.
        const sheetSentBy = body.source === "desk" ? "desk" : "workbench:reassign"
        if (body.dry_run === true) {
          const wouldTell = await tellRemovedChefs(supabase, body.order_id, removedIds, `workbench:${actor.alias}`, true)
          const wouldSend = await sendSheetsToNewTeam(supabase, { orderId: body.order_id, team: want, sentBy: sheetSentBy, send: sendNothing, dryRun: true })
          return NextResponse.json({ ok: true, dryRun: true, added: toAdd.length, cancelled: toCancel.length, notified: wouldTell, sheets: wouldSend, sheetNotice: sheetSendSummaryZh(wouldSend) })
        }
        if (helperClash.length) await supabase.from("order_staff_assignments").update({ assignment_status: "cancelled", updated_at: now }).in("id", helperClash.map((a) => a.id))
        if (toCancel.length) {
          const { error } = await supabase.from("order_staff_assignments").update({ assignment_status: "cancelled", updated_at: now }).in("id", toCancel.map((a) => a.id))
          if (error) throw error
        }
        if (toAdd.length) {
          const { error } = await supabase.from("order_staff_assignments").insert(toAdd.map((sid) => ({ order_id: body.order_id, staff_member_id: sid, assignment_role: "lead_chef", assignment_status: "confirmed", assignment_source: "admin_manual", requested_by_customer: false, notes: str(body.note, 300) || null })))
          if (error) throw error
        }
        // Even split again for everyone still on the party - only when the team changed. Saving the same
        // team again keeps a split the owner set by head (Steven / Sisi 26 / 15, 2026-12-15).
        if (toAdd.length || toCancel.length) {
          const { error: e2 } = await supabase.from("order_staff_assignments").update({ guest_share: null, updated_at: now }).eq("order_id", body.order_id).in("assignment_status", ACTIVE_ASSIGNMENT).neq("assignment_role", HELPER_ROLE)
          if (e2) throw e2
        }
        const { data: names } = want.length ? await supabase.from("staff_members").select("display_name, full_name").in("id", want) : { data: [] }
        await supabase.from("order_events").insert({ order_id: body.order_id, actor: `workbench:${actor.alias}`, action: "chef_assigned", metadata: { staff_member_ids: want, names: (names ?? []).map((n) => n.display_name ?? n.full_name), cancelled: toCancel.length } })
        // 被换下的师傅以前没人通知（45 天 6 场，11-09 Blu 收单 13 分钟后被换掉）：收到过备料单的
        // 现在自动收到「那场改给别人了，你不用去」，他的备料单链接作废。新师傅照旧另外发备料单。
        // quiet（排班图，老板 2026-11-13「有时候我只是在 plan，不需要立刻通知，我需要有个入口最终通知」）：
        // 只改名单，谁都不发。要通知的从备料单链接和名单的差里现算，排班图上点"通知改动"再走 notify_changes。
        if (body.quiet === true) return NextResponse.json({ ok: true, added: toAdd.length, cancelled: toCancel.length, quiet: true })
        const notified = await tellRemovedChefs(supabase, body.order_id, removedIds, `workbench:${actor.alias}`, false)
        // 换上来的人：这单的备料单已经发出去过，他手里还没有，当场发（D-1112-01：不问、不等到早上）。
        // 改单短信只发给手里已经有链接的师傅，不发他就什么都收不到。没发到的进收件箱（[chef_unsent]）。
        // 这单还没人收过备料单就不发：前一天照常一起发。
        const sheets = await sendSheetsToNewTeam(supabase, { orderId: body.order_id, team: want, sentBy: sheetSentBy, send: sendForTeam })
        return NextResponse.json({ ok: true, added: toAdd.length, cancelled: toCancel.length, notified, notice: chefNoticeSummaryZh(notified), sheets, sheetNotice: sheetSendSummaryZh(sheets) })
      }
      case "assign_helpers": {
        // 这一单的帮手换成这几个人（可以是空）。帮手不计工钱、不分人头；已经是这单师傅的人跳过。
        if (!isUuid(body.order_id)) return NextResponse.json({ error: "order_id required" }, { status: 400 })
        const wantH = Array.from(new Set((Array.isArray(body.staff_member_ids) ? body.staff_member_ids : []).filter(isUuid)))
        if (wantH.length && (await orderOutsourced(supabase, body.order_id))) return NextResponse.json({ error: OUTSOURCED_REFUSAL, code: "outsourced" }, { status: 409 })
        const { data: rowsH } = await supabase.from("order_staff_assignments").select("id, staff_member_id, assignment_role").eq("order_id", body.order_id).in("assignment_status", ACTIVE_ASSIGNMENT)
        const leads = new Set((rowsH ?? []).filter((a) => a.assignment_role !== HELPER_ROLE).map((a) => a.staff_member_id))
        const helpersNow = (rowsH ?? []).filter((a) => a.assignment_role === HELPER_ROLE)
        const keep = wantH.filter((sid) => !leads.has(sid))
        const drop = helpersNow.filter((a) => !keep.includes(a.staff_member_id))
        const add = keep.filter((sid) => !helpersNow.some((a) => a.staff_member_id === sid))
        // 撤下来的帮手如果拿过备料单，同样要告诉他；还是这单师傅的人不算撤下。
        const droppedIds = helpersRemovedByAssign(rowsH ?? [], keep)
        if (body.dry_run === true) {
          const wouldTell = await tellRemovedChefs(supabase, body.order_id, droppedIds, `workbench:${actor.alias}`, true)
          return NextResponse.json({ ok: true, dryRun: true, added: add.length, removed: drop.length, notified: wouldTell })
        }
        if (drop.length) {
          const { error } = await supabase.from("order_staff_assignments").update({ assignment_status: "cancelled", updated_at: now }).in("id", drop.map((a) => a.id))
          if (error) throw error
        }
        if (add.length) {
          const { error } = await supabase.from("order_staff_assignments").insert(add.map((sid) => ({ order_id: body.order_id, staff_member_id: sid, assignment_role: HELPER_ROLE, assignment_status: "confirmed", assignment_source: "admin_manual", requested_by_customer: false, notes: "helper" })))
          if (error) throw error
        }
        if (drop.length || add.length) {
          const { data: namesH } = keep.length ? await supabase.from("staff_members").select("display_name, full_name").in("id", keep) : { data: [] }
          await supabase.from("order_events").insert({ order_id: body.order_id, actor: `workbench:${actor.alias}`, action: "helpers_assigned", metadata: { staff_member_ids: keep, names: (namesH ?? []).map((n) => n.display_name ?? n.full_name) } })
        }
        if (body.quiet === true) return NextResponse.json({ ok: true, added: add.length, removed: drop.length, quiet: true })
        const notifiedH = await tellRemovedChefs(supabase, body.order_id, droppedIds, `workbench:${actor.alias}`, false)
        return NextResponse.json({ ok: true, added: add.length, removed: drop.length, notified: notifiedH, notice: chefNoticeSummaryZh(notifiedH) })
      }
      case "notify_batch": {
        // 份额页 / 日历地图点「通知改动」：这一批单子，每位师傅一条短信（notifyBatch）。
        const orderIds = Array.isArray(body.order_ids) ? body.order_ids.filter(isUuid) : []
        if (!orderIds.length) return NextResponse.json({ error: "order_ids required" }, { status: 400 })
        const lines = await notifyBatch(supabase, orderIds, `workbench:${actor.alias}`)
        return NextResponse.json({ ok: true, lines })
      }
      case "notify_changes": {
        // 排班图上悄悄改的名单，最后一次性通知（老板 2026-11-13）。和 assign 平时当场做的是同两件事：
        //   拿着这单备料单、已经不在名单上的人 -> 「那场改给别人了，你不用去」，链接作废
        //   这单备料单已经发出去过、新上来还没拿到的人 -> 当场发备料单
        // 这单一份备料单都没发过就什么都不发（前一天照常一起发）。dry_run:true 只看不发。
        if (!isUuid(body.order_id)) return NextResponse.json({ error: "order_id required" }, { status: 400 })
        const [{ data: teamRows }, { data: linkRows }] = await Promise.all([
          supabase.from("order_staff_assignments").select("staff_member_id").eq("order_id", body.order_id).in("assignment_status", ACTIVE_ASSIGNMENT),
          supabase.from("chef_sheet_links").select("staff_member_id, sent_via, first_opened_at, revoked_at, stale").eq("order_id", body.order_id),
        ])
        const teamNow = Array.from(new Set((teamRows ?? []).map((a) => String(a.staff_member_id))))
        const offIds = staleHolders(teamNow, (linkRows ?? []) as SheetLink[])
        const dry = body.dry_run === true
        const told = await tellRemovedChefs(supabase, body.order_id, offIds, `workbench:${actor.alias}`, dry)
        const sent = await sendSheetsToNewTeam(supabase, { orderId: body.order_id, team: teamNow, sentBy: "workbench:notify", send: dry ? sendNothing : sendForTeam, dryRun: dry })
        if (!dry && (told.length || sent.length)) {
          await supabase.from("order_events").insert({ order_id: body.order_id, actor: `workbench:${actor.alias}`, action: "chef_changes_notified", metadata: { removed: told.map((t) => t.staffId), sheets: sent.map((x) => x.staffId) } })
        }
        return NextResponse.json({ ok: true, dryRun: dry, notified: told, notice: chefNoticeSummaryZh(told), sheets: sent, sheetNotice: sheetSendSummaryZh(sent) })
      }
      case "ack_text": {
        // 「这位师傅发来的不用回了」：电话里说过了、微信上回了。收件箱 [chef] 那条到此为止，
        // 他再发新的照样进来（水位线，和线索的「不用回」一个意思；lib/inbox.ts 读它）。clear:true 撤销。
        const digits = phoneDigits10(str(body.phone, 30))
        let who = digits
        if (!who && isUuid(body.staff_member_id)) {
          const { data: st } = await supabase.from("staff_members").select("phone").eq("id", body.staff_member_id).maybeSingle()
          who = phoneDigits10((st as { phone?: string | null } | null)?.phone ?? null)
        }
        if (!who) return NextResponse.json({ error: "phone or staff_member_id required（这位员工要存了手机号）" }, { status: 400 })
        const key = `chef:ack:${who}`
        if (body.clear === true) {
          const { error } = await supabase.from("lead_watch_notified").delete().eq("key", key)
          if (error) throw error
          return NextResponse.json({ ok: true, cleared: true })
        }
        const { error } = await supabase.from("lead_watch_notified").upsert({ key, kind: "chef", notified_at: now }, { onConflict: "key" })
        if (error) throw error
        return NextResponse.json({ ok: true, ackedUntil: now })
      }
      case "confirm_notice": {
        // 师傅没回「1」，但用别的方式确认了改动（电话、微信、回了句"收到"）：替他把没确认的
        // 改动通知标成已确认。order_id 只标那一场；不给就是他名下全部。
        let staffIds: string[] = isUuid(body.staff_member_id) ? [body.staff_member_id] : []
        const digits = phoneDigits10(str(body.phone, 30))
        if (!staffIds.length && digits) {
          const { data: rows } = await supabase.from("staff_members").select("id, phone").not("phone", "is", null)
          staffIds = ((rows ?? []) as Array<{ id: string; phone: string | null }>).filter((r) => phoneDigits10(r.phone) === digits).map((r) => r.id)
        }
        if (!staffIds.length) return NextResponse.json({ error: "phone or staff_member_id required（要是员工名单里的号码）" }, { status: 400 })
        // 人工确认连「短信没发出去」的那条一起标掉：他是从别的路拿到备料单的（微信发了链接、当面给了）。
        const out = await ackNotices(supabase, { staffIds, orderId: isUuid(body.order_id) ? body.order_id : null, via: `manual:${actor.alias}`, includeFailed: true })
        return NextResponse.json({ ok: true, acked: out.acked, orderIds: out.orderIds })
      }
      case "issue_assets": {
        // 领用登记：一次可以发一整套（帽子 + 厨师服 + 围裙）。同一个人、同一件、
        // 同一天重发只会更新那一行，不会记成领了两件。
        if (!isUuid(body.staff_member_id)) return NextResponse.json({ error: "staff_member_id required" }, { status: 400 })
        const issuedOn = dateOrNull(body.issued_on) ?? ptToday()
        const raw = Array.isArray(body.items) ? body.items : []
        const rows = raw.slice(0, 30).map((x) => {
          const it = (x ?? {}) as Record<string, unknown>
          const key = str(it.item_key, 40)
          const qty = Math.max(1, int(it.qty, 1))
          const cost = it.unit_cost === undefined || it.unit_cost === null ? null : Math.round(Number(it.unit_cost) * 100)
          return {
            staff_member_id: body.staff_member_id as string,
            item_key: key,
            label: assetLabel(key, str(it.label, 80)),
            qty,
            size: str(it.size, 20) || null,
            issued_on: issuedOn,
            unit_cost_cents: Number.isFinite(cost) && (cost as number) >= 0 ? cost : null,
            note: str(it.note, 200) || str(body.note, 200) || null,
            created_by: actor.alias,
            updated_at: now,
          }
        })
        const bad = rows.find((r) => !r.item_key || !r.label)
        if (!rows.length || bad) return NextResponse.json({ error: "每件都要 item_key（目录外的再带一个 label）" }, { status: 400 })
        const { data, error } = await supabase.from("staff_assets").upsert(rows, { onConflict: "staff_member_id,item_key,issued_on" }).select("id, item_key, label, qty")
        if (error) throw error
        return NextResponse.json({ ok: true, issued: data ?? [] })
      }
      case "return_asset": {
        if (!isUuid(body.asset_id)) return NextResponse.json({ error: "asset_id required" }, { status: 400 })
        const { error } = await supabase
          .from("staff_assets")
          .update({ returned_on: dateOrNull(body.returned_on) ?? ptToday(), condition: str(body.condition, 60) || null, note: str(body.note, 200) || undefined, updated_at: now })
          .eq("id", body.asset_id)
        if (error) throw error
        return NextResponse.json({ ok: true })
      }
      case "delete_asset": {
        // 只在记错了的时候用——正常的"还回来了"走 return_asset，别把记录抹掉。
        if (!isUuid(body.asset_id)) return NextResponse.json({ error: "asset_id required" }, { status: 400 })
        const { error } = await supabase.from("staff_assets").delete().eq("id", body.asset_id)
        if (error) throw error
        return NextResponse.json({ ok: true })
      }
      case "send_sheet": {
        // 发备料单：以前只能去发票工具点 Send to Chef，现在订单弹窗里直接发。
        // 真正干活的还是发票工具（它才有发票快照、令牌和 213 线），这里只转发。
        if (!can(actor, "sms")) return NextResponse.json({ error: "没有发短信的权限" }, { status: 403 })
        if (!isUuid(body.order_id)) return NextResponse.json({ error: "order_id required" }, { status: 400 })
        if (!isUuid(body.staff_member_id)) return NextResponse.json({ error: "staff_member_id required" }, { status: 400 })
        const { data: ord } = await supabase.from("orders").select("order_no, invoice_data, dispatch_plan").eq("id", body.order_id).maybeSingle()
        const orderNo = str((ord as { order_no?: string | null } | null)?.order_no, 30)
        if (!orderNo) return NextResponse.json({ error: "这单还没有订单号" }, { status: 400 })
        if (isOutsourced(ord as { dispatch_plan?: unknown } | null)) return NextResponse.json({ error: OUTSOURCED_REFUSAL, code: "outsourced" }, { status: 409 })
        if (!(ord as { invoice_data?: unknown } | null)?.invoice_data) {
          return NextResponse.json({ error: "这单还没在发票工具里存过发票，先保存一次发票再发备料单。" }, { status: 400 })
        }
        // 发票工具说订单缺东西（order_lint / staffing_lint）时不发，把缺什么带回工作台（409），
        // 确认过了带 force:true 再发一次。
        const sent = await sendSheetViaInvoice({
          orderNo,
          staffMemberId: body.staff_member_id,
          note: str(body.note, 300) || undefined,
          sendSms: body.send_sms !== false,
          sentBy: `workbench:${actor.alias}`,
          force: body.force === true,
          skipReview: body.skip_review === true,
          skipReviewWhy: str(body.skip_review_why, 500) || undefined,
        })
        if (!sent.ok) {
          return NextResponse.json({ error: sent.error, ...(sent.code ? { code: sent.code } : {}), ...(sent.blocking ? { blocking: sent.blocking } : {}) }, { status: sent.status })
        }
        return NextResponse.json({ ok: true, url: sent.url, expiresAt: sent.expiresAt, resent: sent.resent, sms: sent.sms })
      }
      case "set_cash": {
        if (!isUuid(body.assignment_id)) return NextResponse.json({ error: "assignment_id required" }, { status: 400 })
        const cents = body.cash_cents === null ? null : Math.max(0, int(body.cash_cents))
        const { error } = await supabase.from("order_staff_assignments").update({ cash_collected_cents: cents, updated_at: now }).eq("id", body.assignment_id)
        if (error) throw error
        return NextResponse.json({ ok: true })
      }
      case "card_lookup": {
        // 刷卡那场：用订单上的 Stripe 付款查一次真实到账。以前要自己去 Stripe
        // 后台导表，现在按一下就把总额、手续费、净额拉回来。这只是查，
        // 老板确认了才写。
        if (!isUuid(body.assignment_id)) return NextResponse.json({ error: "assignment_id required" }, { status: 400 })
        const { data: asn } = await supabase.from("order_staff_assignments").select("order_id").eq("id", body.assignment_id).maybeSingle()
        if (!asn) return NextResponse.json({ error: "assignment not found" }, { status: 404 })
        const { data: ord } = await supabase.from("orders").select("balance_due_cents, quoted_total_cents, created_at, invoice_data, chosen_gratuity_cents, guest_adult_count, guest_child_count").eq("id", asn.order_id).maybeSingle()
        const { data: pays } = await supabase
          .from("payments")
          .select("id, type, provider, status, amount_cents, external_payment_id, paid_at")
          .eq("order_id", asn.order_id)
          .eq("status", "paid")
          .order("paid_at", { ascending: false })
        const rows = (pays ?? []) as Array<{ id: string; type: string; provider: string; amount_cents: number; external_payment_id: string | null; paid_at: string | null }>
        // 一单可以分几笔刷（Ethlyn RH-20261023-1733，2026-11-28：$2,600 + $265）：同一单的 Stripe
        // 尾款全部加起来算。以前只拿最近的一笔——$265 被当成整场的刷卡，再扣整场的税，小费算不对。
        const finals = rows.filter((r) => r.provider === "stripe" && r.type === "final" && r.external_payment_id)
        const cards = finals.length ? finals : rows.filter((r) => r.provider === "stripe" && r.external_payment_id).slice(0, 1)
        const balanceNow = Math.max(0, ord?.balance_due_cents ?? 0)
        if (!cards.length) {
          return NextResponse.json({ ok: true, found: false, balanceRefCents: balanceNow, reason: "这单在 payments 里没有 Stripe 付款，金额自己填。" })
        }
        const cardIds = new Set(cards.map((r) => r.id))
        // 这笔之外已经收到的钱（押金等），用来还原当天该收多少尾款——尾款一旦
        // 登记，orders.balance_due_cents 就变 0 了，不能只看它。
        //
        // 同一单既登记过"现金尾款"又刷了卡，那笔现金是记重了（Faith Tucker 10-11：先点了
        // "师傅代收现金"记了 $2,196.20，14 分钟后客人刷了卡——尾款被当成已经收过，整笔
        // 刷卡 $2,750 全算成了小费）。手工记的尾款如果一笔就顶满了整个尾款，就不算它；
        // 真是"一部分现金一部分刷卡"的（手工那笔小于尾款）照常扣。
        const rest = rows.filter((r) => !cardIds.has(r.id))
        const nonFinal = rest.filter((r) => r.type !== "final").reduce((n, r) => n + (r.amount_cents ?? 0), 0)
        const fullBalance = Math.max(0, (ord?.quoted_total_cents ?? 0) - nonFinal)
        const dupCash = rest.filter((r) => r.type === "final" && r.provider !== "stripe" && fullBalance > 0 && (r.amount_cents ?? 0) >= fullBalance)
        const duplicateCashCents = dupCash.reduce((n, r) => n + (r.amount_cents ?? 0), 0)
        const others = rest.filter((r) => !dupCash.includes(r)).reduce((n, r) => n + (r.amount_cents ?? 0), 0)
        const fromTotal = Math.max(0, (ord?.quoted_total_cents ?? 0) - others)
        const balanceRefCents = duplicateCashCents > 0 ? fromTotal : balanceNow > 0 ? balanceNow : fromTotal
        // 手续费一律按 4% 计（2026-09-28 用户定）：不查 Stripe 实扣，
        // 和发票上收客人的 Card Processing Fee 用同一个数。gross 就是
        // payments 里记的实刷金额，所以这里连 Stripe API 都不用碰。
        // 2026-10-01 起刷卡价 = 现金价 × 1.04（发票刷卡价、/pay 专属链接同一
        // 口径），所以 4% 要从实刷里 ÷1.04 拿掉，不是 ×0.96——后者多扣一点，
        // 师傅拿到的就比 /pay 上告诉客人的"$X for your chef"少（$1,213.87 少 $1.86）。
        // 那是 v1（10-05 及之前的单）。v2 "by method"（D-1006-05，10-06 起）：刷卡账 =
        // 现金尾款 + 派对地址的销售税 + 刷卡手续费 3% + 小费。拆回来和
        // /pay 记账同一套：手续费按实刷算，税是发票引擎给的这单的税（不用常数税率
        // 重算），剩下的抵尾款，再剩下的是小费。公司净得 = 实刷 − 税 − 手续费 − 小费。
        const terms = termsOfOrder(ord ?? {})
        const v2 = terms === "v2_by_method"
        const grossCents = cards.reduce((n, r) => n + (r.amount_cents ?? 0), 0)
        const tax = v2 ? await invoiceTaxFor(String(asn.order_id), ord ?? null) : null
        const taxCents = tax?.taxCents ?? 0
        const feeCents = v2 ? Math.round(cardProcessingFeeInside(grossCents / 100) * 100) : grossCents - Math.round(grossCents / (1 + CARD_FEE_RATE))
        const netCents = Math.max(0, grossCents - taxCents - feeCents)
        // 同一场几位主厨：卡上小费平分（老板 2026-12-06，Kande 12/5「两个师傅的小费也要均分」）。
        // 分的人和人头平分同一拨：在岗、不是帮手、不是一口价（lib/card-tip-split.ts）。
        // 实刷、税、手续费也按同样的份拆给这一位记，师傅对账单上那行
        // "到账 − 尾款 = 小费" 才对得上他自己那份。
        const tipTotalCents = Math.max(0, netCents - balanceRefCents)
        const { data: mates } = await supabase
          .from("order_staff_assignments")
          .select("id, staff_member_id, created_at, pay_fixed_cents, guest_share")
          .eq("order_id", asn.order_id)
          .in("assignment_status", ACTIVE_ASSIGNMENT)
          .neq("assignment_role", HELPER_ROLE)
        const mateRows = (mates ?? []) as Array<{ id: string; staff_member_id: string; created_at: string | null; pay_fixed_cents: number | null; guest_share: number | null }>
        const sharing = mateRows.filter((m) => m.pay_fixed_cents == null)
        const sharerRows = orderSharers(sharing.map((m) => ({ id: String(m.id), createdAt: m.created_at })))
        // 派工上记了和平分不一样的人头：小费（连同实刷、税、手续费的份）按这个人头比拆
        // （老板 2026-12-15「小费之后分也按照这个人头比来分」，lib/guest-share.ts）。
        const units = shareUnits(sharing.map((m) => ({ id: String(m.id), guestShare: m.guest_share })), (ord?.guest_adult_count ?? 0) + (ord?.guest_child_count ?? 0))
        const split = cardShareFor(sharerRows, String(body.assignment_id), units ? new Map(sharing.map((m, i) => [String(m.id), units[i]])) : null)
        let tipShareNames: string[] = []
        if (split.n > 1) {
          const staffIds = sharerRows.map((s) => mateRows.find((m) => String(m.id) === s.id)?.staff_member_id).filter(Boolean) as string[]
          const { data: staffRows } = await supabase.from("staff_members").select("id, display_name, full_name").in("id", staffIds)
          const byId = new Map(((staffRows ?? []) as Staff[]).map((s) => [String(s.id), nameOf(s)]))
          tipShareNames = staffIds.map((id) => byId.get(id) ?? "?")
        }
        return NextResponse.json({
          ok: true,
          found: true,
          // Several card payments: all their ids, so the settlement's reference names each one.
          paymentId: cards.map((r) => r.external_payment_id).join(" + "),
          paymentCount: cards.length,
          paidAt: cards[0].paid_at,
          grossCents,
          feeCents,
          taxCents,
          netCents,
          balanceRefCents,
          terms,
          taxRateLabel: tax?.rateLabel ?? null,
          // "default" = the invoice has not been rated by the party address yet; the
          // tax above is an estimate and the owner should re-rate before booking it.
          taxRateSource: tax?.source ?? "none",
          feeRatePct: v2 ? CARD_PROCESSING_RATE * 100 : CARD_FEE_RATE * 100,
          feeFixedCents: 0,
          // What the customer typed on /pay as the chef's gratuity (the split at payment time).
          // 记重的时候 /pay 当时也是按"尾款已收"拆的，那个数不可信，不给。
          chosenTipCents: duplicateCashCents > 0 ? null : typeof ord?.chosen_gratuity_cents === "number" ? ord.chosen_gratuity_cents : null,
          // > 0 = 这单还挂着一笔记重了的现金尾款，页面要提醒。
          duplicateCashCents,
          // 整场的小费（净额 − 应收尾款），和这一位的那份。只有一位主厨时两个一样。
          tipTotalCents,
          tipCents: split.share(tipTotalCents),
          // 几位平分、是谁（派工先后）；tipSharer = false：点的这位是帮手或一口价，不参与分。
          tipShareN: split.n,
          tipShareNames,
          // 按人头比拆时每位的人头（和 tipShareNames 同一个次序）；平分时 null。
          tipShareUnits: split.units,
          tipSharer: split.index >= 0,
          // 这一位记账用的那份实刷 / 税 / 手续费（一位主厨时就是整笔；不参与分的照整笔记，小费是 0）。
          grossShareCents: split.index >= 0 ? split.share(grossCents) : grossCents,
          taxShareCents: split.index >= 0 ? split.share(taxCents) : taxCents,
          feeShareCents: split.index >= 0 ? split.share(feeCents) : feeCents,
        })
      }
      case "recompute_gratuity": {
        // 订单上的师傅小费按 Stripe 实际到账重算：这单每一笔 /pay 付款各自的小费相加
        // （lib/paid-gratuity.ts）。修一单分几笔付、被后一笔冲掉的小费（Ethlyn RH-20261023-1733，
        // 2026-11-28）。dry_run 只算不写。
        if (!isUuid(body.order_id)) return NextResponse.json({ error: "order_id required" }, { status: 400 })
        const { data: before } = await supabase.from("orders").select("order_no, chosen_gratuity_cents").eq("id", body.order_id).maybeSingle()
        if (!before) return NextResponse.json({ error: "order not found" }, { status: 404 })
        const fetchTip = stripeSessionTipFetcher(getStripeServerClient())
        if (body.dry_run === true) {
          const { rows, refunded } = await loadPaidTips(supabase, body.order_id, fetchTip)
          const sum = sumPaidTips(rows, refunded)
          return NextResponse.json({ ok: true, dryRun: true, orderNo: before.order_no, beforeCents: before.chosen_gratuity_cents ?? null, ...sum, payments: rows })
        }
        const result = await recomputePaidGratuity(supabase, body.order_id, fetchTip)
        if (result.wrote) {
          await supabase.from("order_events").insert({
            order_id: body.order_id,
            actor: `workbench:${actor.alias}`,
            action: "gratuity_recomputed",
            metadata: { before_cents: before.chosen_gratuity_cents ?? null, after_cents: result.cents, payments: result.counted },
          })
        }
        return NextResponse.json({ ok: true, orderNo: before.order_no, beforeCents: before.chosen_gratuity_cents ?? null, ...result })
      }
      case "add_adjustment": {
        // 补差 / 扣款（2026-10-23 起结算就会读，2026-11-28 补上这个入口）：结过的场事后发现算错了，
        // 不动已经结的那张单，在这位员工的下一期结算里加一行。存成 chef_files kind="other"、
        // status="approved"、amount_cents 带正负号（正 = 补给师傅，负 = 扣），title 是名目。
        // 第一笔：Blu 11/22 Ashley Randall 的 4 张单租桌子，11-28 老板定桌子 $2 一张，补 $8。
        if (!isUuid(body.id)) return NextResponse.json({ error: "id required" }, { status: 400 })
        const cents = int(body.amount_cents, 0)
        if (!cents || Math.abs(cents) > 100000) return NextResponse.json({ error: "金额要非零、绝对值不超过 $1,000（amount_cents，正 = 补、负 = 扣）" }, { status: 400 })
        const title = str(body.title, 120)
        if (!title) return NextResponse.json({ error: "名目必填（写清楚哪场、为什么补或扣）" }, { status: 400 })
        const { data: st } = await supabase.from("staff_members").select("id").eq("id", body.id).maybeSingle()
        if (!st) return NextResponse.json({ error: "员工不存在" }, { status: 404 })
        const { data: row, error } = await supabase
          .from("chef_files")
          .insert({
            staff_member_id: body.id,
            order_id: isUuid(body.order_id) ? body.order_id : null,
            kind: "other",
            title,
            amount_cents: cents,
            status: "approved",
            approved_at: now,
            approved_by: actor.alias,
            note: str(body.note, 300) || null,
            uploaded_by: `workbench:${actor.alias}`,
          })
          .select("id")
          .single()
        if (error) throw error
        return NextResponse.json({ ok: true, id: row.id, amountCents: cents, title })
      }
      case "add_review": {
        // 每周搜师傅名字（Google/Yelp）搜到的好评，一条一条记：无图 $2、带图 $3。
        // 金额录入时冻结，以后调价不改老账。
        if (!isUuid(body.id)) return NextResponse.json({ error: "id required" }, { status: 400 })
        const platform = ["google", "yelp", "other"].includes(String(body.platform)) ? String(body.platform) : "google"
        const hasPhoto = body.has_photo === true
        const { data: rev, error } = await supabase
          .from("chef_review_bonuses")
          .insert({
            staff_member_id: body.id,
            platform,
            review_date: dateOrNull(body.review_date) ?? ptToday(),
            reviewer: str(body.reviewer, 80) || null,
            has_photo: hasPhoto,
            excerpt: str(body.excerpt, 300) || null,
            url: str(body.url, 500) || null,
            order_id: isUuid(body.order_id) ? body.order_id : null,
            cents: hasPhoto ? REVIEW_PHOTO_CENTS : REVIEW_PLAIN_CENTS,
            created_by: actor.alias,
          })
          .select("id, cents")
          .single()
        if (error) throw error
        return NextResponse.json({ ok: true, id: rev.id, cents: rev.cents })
      }
      case "delete_review": {
        // 只删还没结算的；结过的已经在对账单里，不能抹。
        if (!isUuid(body.review_id)) return NextResponse.json({ error: "review_id required" }, { status: 400 })
        // 好评主档若挂着这条奖励，一并解开（那条评价回到“可再记”状态）。
        await supabase.from("business_reviews").update({ bonus_id: null, staff_member_id: null }).eq("bonus_id", body.review_id)
        const { error } = await supabase.from("chef_review_bonuses").delete().eq("id", body.review_id).is("settlement_id", null)
        if (error) throw error
        return NextResponse.json({ ok: true })
      }
      case "set_fixed_pay": {
        // 这场一口价（老板 2026-11-13）：amount 美元；null / "" = 取消，回到按人头算。结过的场不能改。
        if (!isUuid(body.assignment_id)) return NextResponse.json({ error: "assignment_id required" }, { status: 400 })
        const raw = body.amount
        const cents = raw === null || raw === undefined || raw === "" ? null : Math.round(Number(raw) * 100)
        if (cents !== null && (!Number.isFinite(cents) || cents < 0)) return NextResponse.json({ error: "金额不对" }, { status: 400 })
        const { data: row } = await supabase.from("order_staff_assignments").select("order_id, settled_at, pay_settled_at").eq("id", body.assignment_id).maybeSingle()
        if (!row) return NextResponse.json({ error: "not found" }, { status: 404 })
        if (row.settled_at || row.pay_settled_at) return NextResponse.json({ error: "这场已经结过了，先撤销再改" }, { status: 400 })
        const { error } = await supabase.from("order_staff_assignments").update({ pay_fixed_cents: cents, updated_at: now }).eq("id", body.assignment_id)
        if (error) throw error
        // 平分的人数变了：同场别的师傅还没结的，份额回到读的时候现算。
        await supabase.from("order_staff_assignments").update({ guest_share: null, updated_at: now }).eq("order_id", row.order_id).in("assignment_status", ACTIVE_ASSIGNMENT).is("settled_at", null).is("pay_settled_at", null)
        await supabase.from("order_events").insert({ order_id: row.order_id, actor: `workbench:${actor.alias}`, action: "chef_fixed_pay", metadata: { assignment_id: body.assignment_id, cents } })
        return NextResponse.json({ ok: true })
      }
      case "set_shares": {
        // 同一场几位主厨按人头拆（老板 2026-12-26「给 sisi 分配 15 人 给 gary 分配剩下的」，工作台份额页上改）：
        // shares = { 师傅 id: 几位（真实人数，大人 + 小孩）}；null = 回到平分。工钱、桌椅、卡上小费、份额页都按这个比
        // （lib/guest-share.ts）。一口价的人不分；结过的场不能改。
        if (!isUuid(body.order_id)) return NextResponse.json({ error: "order_id required" }, { status: 400 })
        const { data: rows } = await supabase.from("order_staff_assignments").select("id, staff_member_id, pay_fixed_cents, settled_at, pay_settled_at").eq("order_id", body.order_id).in("assignment_status", ACTIVE_ASSIGNMENT).neq("assignment_role", HELPER_ROLE)
        const sharing = (rows ?? []).filter((r) => r.pay_fixed_cents == null)
        if (sharing.length < 2) return NextResponse.json({ error: "这单不到两位按人头分的师傅" }, { status: 400 })
        if (sharing.some((r) => r.settled_at || r.pay_settled_at)) return NextResponse.json({ error: "这场已经结过了，先撤销再改" }, { status: 400 })
        const raw = body.shares
        let values: Map<string, number> | null = null
        if (raw !== null && raw !== undefined) {
          if (typeof raw !== "object") return NextResponse.json({ error: "shares 不对" }, { status: 400 })
          values = new Map()
          for (const r of sharing) {
            const v = Number((raw as Record<string, unknown>)[r.staff_member_id])
            if (!Number.isFinite(v) || v < 0 || v > 500 || Math.round(v) !== v) return NextResponse.json({ error: "每位师傅都要填一个整数人数" }, { status: 400 })
            values.set(String(r.id), v)
          }
          if (![...values.values()].some((v) => v > 0)) return NextResponse.json({ error: "人数不能全是 0" }, { status: 400 })
        }
        for (const r of sharing) {
          const { error } = await supabase.from("order_staff_assignments").update({ guest_share: values ? values.get(String(r.id)) : null, updated_at: now }).eq("id", r.id)
          if (error) throw error
        }
        await supabase.from("order_events").insert({ order_id: body.order_id, actor: `workbench:${actor.alias}`, action: "chef_shares_set", metadata: { shares: values ? Object.fromEntries(sharing.map((r) => [r.staff_member_id, values!.get(String(r.id))])) : null } })
        return NextResponse.json({ ok: true })
      }
      case "set_tables": {
        // 发票没写但实际带了桌椅（或反过来）：手动扳一下，null = 回到按发票判。
        if (!isUuid(body.assignment_id)) return NextResponse.json({ error: "assignment_id required" }, { status: 400 })
        const v = body.has_tables === null ? null : body.has_tables === true
        const { error } = await supabase.from("order_staff_assignments").update({ has_tables_override: v, updated_at: now }).eq("id", body.assignment_id)
        if (error) throw error
        return NextResponse.json({ ok: true })
      }
      case "set_settlement": {
        // 这场的尾款怎么收的。填了才进本期结算。
        if (!isUuid(body.assignment_id)) return NextResponse.json({ error: "assignment_id required" }, { status: 400 })
        if (body.method === null) {
          const { error } = await supabase
            .from("order_staff_assignments")
            .update({ settlement_method: null, settlement_at: null, card_gross_cents: null, card_fee_cents: null, card_tip_cents: null, settlement_ref: null, updated_at: now })
            .eq("id", body.assignment_id)
          if (error) throw error
          // 改回待确认：之前点"师傅代收现金"时在订单上记的那笔已收一并撤掉。
          const { data: asn0 } = await supabase.from("order_staff_assignments").select("order_id").eq("id", body.assignment_id).maybeSingle()
          const voided0 = asn0 ? await voidManualCashFinal(supabase, String(asn0.order_id), actor.alias, "settlement method cleared") : 0
          return NextResponse.json({ ok: true, cleared: true, voidedCashCents: voided0 })
        }
        const method = str(body.method, 10) as SettleMethod
        if (!SETTLE_METHODS.has(method)) return NextResponse.json({ error: "method 只能是 cash / card / prepaid / other" }, { status: 400 })
        // 还没办的派对不能登记"师傅代收现金"：钱还没收，记上就会把订单标成已付清，
        // 师傅的备料单写"不用收钱"、客人的发票也显示付清。Hilary Shepard 10-23 的单
        // 10-17 夜里在 Blu 的结算里被记了 $599 现金（2026-10-22 发现）。event_start 存的是墙上时间。
        if (method === "cash") {
          const { data: asnE } = await supabase.from("order_staff_assignments").select("order_id, orders(event_start)").eq("id", body.assignment_id).maybeSingle()
          const ordE = (asnE as { orders?: { event_start?: string | null } | Array<{ event_start?: string | null }> | null } | null)?.orders
          const evStart = (Array.isArray(ordE) ? ordE[0]?.event_start : ordE?.event_start) ?? null
          const evDay = evStart ? String(evStart).slice(0, 10) : null
          if (evDay && evDay > ptToday()) {
            return NextResponse.json({ error: `这场 ${evDay} 还没办，现金还没收——办完再登记"师傅代收现金"。要先付工钱，直接结算就行（没确认尾款的场只结工钱）。` }, { status: 400 })
          }
        }
        const dollars = (v: unknown) => (v === undefined || v === null || v === "" ? null : Math.round(Number(v) * 100))
        const nums = { cash: dollars(body.cash_collected), gross: dollars(body.card_gross), fee: dollars(body.card_fee), tip: dollars(body.card_tip), cashTip: dollars(body.cash_tip) }
        for (const v of Object.values(nums)) if (v !== null && !Number.isFinite(v)) return NextResponse.json({ error: "金额不对" }, { status: 400 })
        const patch: Record<string, unknown> = {
          settlement_method: method,
          settlement_at: now,
          settlement_ref: str(body.ref, 80) || null,
          settlement_note: str(body.note, 300) || null,
          // 代收现金只有 cash 这一路；刷卡的钱进我们账上，师傅手上是 0。
          cash_collected_cents: method === "cash" ? Math.max(0, nums.cash ?? 0) : 0,
          card_gross_cents: method === "card" ? nums.gross : null,
          card_fee_cents: method === "card" ? nums.fee : null,
          card_tip_cents: method === "card" ? Math.max(0, nums.tip ?? 0) : 0,
          updated_at: now,
        }
        // 客人当场塞的现金小费，哪种收款方式都可能有；师傅自己留着，不进净额。
        if (nums.cashTip !== null) patch.cash_tip_cents = Math.max(0, nums.cashTip)
        const { error } = await supabase.from("order_staff_assignments").update(patch).eq("id", body.assignment_id)
        if (error) throw error
        // 订单侧同步（2026-09-28 用户定：手动"登记尾款已收"卡已删，这里是唯一入口）：
        //   cash    -> 师傅代收里抵尾款的部分记成 cash 已收（超出部分是小费，不进订单）
        //   prepaid -> 老板说钱早到了（老单的 Zelle/转账；10-06 起客人不再走这些渠道，D-1006-06），把还挂着的尾款记成已收
        //   card    -> /pay 的 webhook 自己会记，这里不动
        let orderSync: string | null = null
        if (method === "card") {
          // 先记过现金、其实是刷卡：把那笔现金已收撤掉，订单上只留 Stripe 那笔。
          const { data: asn1 } = await supabase.from("order_staff_assignments").select("order_id").eq("id", body.assignment_id).maybeSingle()
          const voided1 = asn1 ? await voidManualCashFinal(supabase, String(asn1.order_id), actor.alias, "settled as card; the cash final was logged by mistake") : 0
          if (voided1 > 0) orderSync = `之前误记的现金尾款 $${(voided1 / 100).toFixed(2)} 已从订单上撤掉`
        }
        if (method === "cash" || method === "prepaid") {
          const { data: asn2 } = await supabase.from("order_staff_assignments").select("order_id").eq("id", body.assignment_id).maybeSingle()
          const { data: ord2 } = asn2
            ? await supabase.from("orders").select("id, balance_due_cents").eq("id", asn2.order_id).maybeSingle()
            : { data: null }
          const due = ord2?.balance_due_cents ?? 0
          if (ord2 && due > 0) {
            const amountCents = method === "cash" ? Math.min(Math.round(nums.cash ?? 0), due) : due
            if (amountCents > 0) {
              const r = await registerFinalPayment(supabase, {
                orderId: ord2.id as string,
                amountCents,
                channel: method === "cash" ? "cash" : "other",
                operator: actor.alias,
                entrySurface: "chef_settlement",
                note: method === "cash" ? "chef collected at the party" : "prepaid/transfer per settlement",
              })
              orderSync = r.ok ? `订单已同步登记已收 $${(amountCents / 100).toFixed(2)}` : `订单登记没成：${r.error}`
            }
          }
        }
        return NextResponse.json({ ok: true, orderSync })
      }
      case "settle":
      case "draft_statement": {
        // draft_statement = 只发对账单：算法和结清一模一样，存一张 status=draft 的单子
        // 给师傅看，场次一个都不动（老板 2026-11-09：要先看对账单，师傅才交钱，
        // 收到了再结清）。再点一次就按现在的数重算同一张，链接不变。结清时沿用这张。
        const draftOnly = action === "draft_statement"
        if (draftOnly && Array.isArray(body.assignment_ids)) return NextResponse.json({ error: "对账单按整期发，不按单场" }, { status: 400 })
        // 一次结账。每场分两种：
        //   办完了 + 确认过尾款怎么收的  -> 全结（工钱 + 小费 − 代收），这场清了
        //   还没办完 / 还没确认           -> 只结工钱（提前付），代收和小费等派对
        //                                    办完再补一笔，这场先不算清
        // 工钱结过的场再全结时工钱记 0，不会付两次。
        if (!isUuid(body.id)) return NextResponse.json({ error: "id required" }, { status: 400 })
        const world = await loadWorld(supabase)
        const chef = world.staff.find((s) => s.id === body.id)
        if (!chef) return NextResponse.json({ error: "not found" }, { status: 404 })
        const staffById = new Map(world.staff.map((s) => [s.id, s]))
        const byOrder = new Map<string, Assignment[]>()
        for (const a of world.assignments) (byOrder.get(a.order_id) ?? byOrder.set(a.order_id, []).get(a.order_id)!).push(a)
        const today = ptToday()
        const only = Array.isArray(body.assignment_ids) ? new Set(body.assignment_ids.filter(isUuid)) : null
        const mine = world.assignments
          .filter((a) => a.staff_member_id === body.id && !a.settled_at && world.orderMap.has(a.order_id))
          .map((a) => shiftOf(a, world.orderMap.get(a.order_id)!, byOrder.get(a.order_id) ?? [a], staffById, world.cashReported, world.drive))
          .filter((x) => x.orderStatus !== "cancelled")
        // 逐场结：老板点哪场结哪场（包括提前结一场还没办的）。
        // 一键结清：只收已经办完并确认过收款方式的，外加之前提前结过工钱、
        // 现在终于确认了的那些。
        // 一键结清收两种：办完且确认了方式的，以及"提前结算"确认过代收的
        // 未办场（周日并进周六，2026-09-28 用户定）。
        const picked = only ? mine.filter((x) => only.has(x.assignmentId)) : mine.filter((x) => !!x.method)
        // 有收款方式的就全结——包括还没办的场（提前结算=按师傅代收现金处理，
        // 2026-09-28 用户定）。没有方式的才退回"只结工钱"。
        const ready = picked.filter((x) => !!x.method)
        const early = picked.filter((x) => !x.method)
        const { data: approved } = await supabase.from("chef_files").select("id, amount_cents").eq("staff_member_id", body.id).eq("kind", "receipt").eq("status", "approved")
        const reimb = only ? [] : approved ?? []
        // 补差 / 扣款（2026-10-23）：结过的场事后发现算错了——路费少给、食材加工费漏扣——
        // 不动已经结的那张单，在下一期结算里加一行，名目写清楚。存在 chef_files 里
        // kind="other"、status="approved"、amount_cents 带正负号（正 = 补给师傅，负 = 扣），title 是名目。
        const { data: adjRows } = await supabase.from("chef_files").select("id, title, amount_cents, order_id").eq("staff_member_id", body.id).eq("kind", "other").eq("status", "approved").not("amount_cents", "is", null)
        // 单场结：只带挂在这几场上的补差/扣款（老板 2026-12-07 起这些显示在那一场里，结那一场就一起结掉）。
        const pickedOrders = new Set(picked.map((x) => x.orderId))
        const adjust = ((adjRows ?? []) as Array<{ id: string; title: string | null; amount_cents: number | null; order_id: string | null }>).filter((f) => !only || (!!f.order_id && pickedOrders.has(f.order_id)))
        const adjustCents = adjust.reduce((a, f) => a + (f.amount_cents ?? 0), 0)
        // 好评奖励 2026-09-28 起默认每月单独结（settle_reviews 出自己的对账单）；
        // 2026-11-09 老板：结算时可以勾"好评一起结"，待结的好评就并进这一期（include_reviews）。
        // 单场结不带好评。
        type RevRow = { id: string; platform: string; review_date: string; reviewer: string | null; has_photo: boolean; excerpt: string | null; url?: string | null; cents: number }
        let reviewRows2: RevRow[] = []
        if (body.include_reviews === true && !only) {
          const { data: revPending } = await supabase.from("chef_review_bonuses").select("id, platform, review_date, reviewer, has_photo, excerpt, url, cents").eq("staff_member_id", body.id).is("settlement_id", null).order("review_date")
          reviewRows2 = (revPending ?? []) as RevRow[]
        }
        // 工钱：这一轮真正要付的（提前结过的不再付）。桌椅和路费跟着"这场
        // 真办完了"走：提前结只付人头费，桌椅路费等收尾那笔一起清。
        const payOf = (x: (typeof picked)[number]) => (x.paySettledAt ? 0 : x.payCents)
        const pay = picked.reduce((a, x) => a + payOf(x), 0)
        const tables = ready.reduce((a, x) => a + x.tablesCents, 0)
        const travel = ready.reduce((a, x) => a + x.travelCents, 0)
        const prepFee = ready.reduce((a, x) => a + x.prepFeeCents, 0)
        const review = reviewRows2.reduce((a, r) => a + (r.cents ?? 0), 0)
        const cash = ready.reduce((a, x) => a + x.cashCents, 0)
        const tip = ready.reduce((a, x) => a + x.cardTipCents, 0)
        const reimbCents = reimb.reduce((a, f) => a + (f.amount_cents ?? 0), 0)
        if (!picked.length && !reimb.length && !adjust.length && !reviewRows2.length) {
          return NextResponse.json({ error: "没有可结的：先确认每场尾款怎么收的（还没办的场用\"提前结算\"，按师傅代收现金处理）。" }, { status: 400 })
        }
        const net = pay + tables + travel + review + reimbCents + adjustCents + tip - cash - prepFee
        const dates = picked.map((x) => x.date).filter(Boolean).sort()
        const rate = rateOf(chef)
        // 对账单快照：师傅链接里看到的每一行，都是此刻算好存死的。
        const token = randomBytes(16).toString("base64url")
        const lines = {
          v: 1,
          chef: nameOf(chef),
          period: { start: dates[0] ?? today, end: dates[dates.length - 1] ?? today },
          generatedAt: now,
          rate: rate ? { baseCents: rate.base_pay_cents, headFrom: rate.head_from, perHeadCents: rate.per_head_cents } : null,
          rules: { kidFactor: KID_HEAD_FACTOR, tablePerHeadCents: TABLE_CHAIR_PER_HEAD_CENTS, chairOnlyCents: CHAIR_ONLY_CENTS, tableOnlyCents: TABLE_ONLY_CENTS, travelFreeMiles: TRAVEL_FREE_MILES, travelBaseCents: TRAVEL_BASE_CENTS, travelPerMileCents: TRAVEL_PER_MILE_CENTS, reviewPlainCents: REVIEW_PLAIN_CENTS, reviewPhotoCents: REVIEW_PHOTO_CENTS },
          parties: picked
            .sort((x, y) => (x.date || "").localeCompare(y.date || ""))
            .map((x) => ({
              date: x.date,
              orderNo: x.orderNo,
              customer: (x.customer ?? "").trim().split(/\s+/)[0] || "Guest",
              city: (x.address ?? "").split(",").slice(-3, -2).join("").trim() || null,
              counts: x.counts,
              ...(x.chefRule ? { chefRule: x.chefRule.label } : {}),
              teamSize: x.payFixedCents != null ? 1 : x.team.length - x.team.filter((t) => t.fixed).length,
              ...(x.payFixedCents != null ? { fixedPay: true } : {}),
              method: x.method,
              prepaidOnly: !x.method,
              payPrepaid: !!x.paySettledAt,
              miles: x.miles,
              tableHeads: x.tableHeads,
              ...(x.setupPieces.chairs || x.setupPieces.tables ? { setupPieces: x.setupPieces } : {}),
              payCents: payOf(x),
              tablesCents: x.method ? x.tablesCents : 0,
              travelCents: x.method ? x.travelCents : 0,
              prepFeeCents: x.method ? x.prepFeeCents : 0,
              cardTipCents: x.method ? x.cardTipCents : 0,
              cardGrossCents: x.cardGrossCents,
              cardFeeCents: x.cardFeeCents,
              pricingTerms: x.pricingTerms,
              cashCents: x.method ? x.cashCents : 0,
              cashTipCents: x.cashTipCents,
              subtotalCents: payOf(x) + (x.method ? x.tablesCents + x.travelCents + x.cardTipCents - x.cashCents - x.prepFeeCents : 0),
            })),
          reviews: reviewRows2.map((r) => ({ platform: r.platform, date: r.review_date, reviewer: r.reviewer, hasPhoto: r.has_photo, excerpt: r.excerpt, url: r.url ?? null, cents: r.cents })),
          reimb: { count: reimb.length, cents: reimbCents },
          // orderNo：挂在本期某一场上的，对账单把它放进那一场的卡片（老板 2026-12-07「得分摊到每单里去看」）。
          adjustments: adjust.map((f) => {
            const on = f.order_id ? picked.find((x) => x.orderId === f.order_id) : undefined
            return { title: (f.title ?? "").trim() || "调整", cents: f.amount_cents ?? 0, ...(on?.orderNo ? { orderNo: on.orderNo } : {}) }
          }),
          totals: { payCents: pay, tablesCents: tables, travelCents: travel, prepFeeCents: prepFee, reviewCents: review, tipCents: tip, cashCents: cash, reimbCents, adjustCents, netCents: net },
        }
        const figures = {
          period_start: dates[0] ?? null,
          period_end: dates[dates.length - 1] ?? null,
          shifts: picked.length,
          pay_cents: pay,
          reimb_cents: reimbCents,
          cash_cents: cash,
          tip_cents: tip,
          tables_cents: tables,
          travel_cents: travel,
          prep_fee_cents: prepFee,
          review_cents: review,
          lines,
          net_cents: net,
        }
        const { data: openDraft } = await supabase.from("chef_settlements").select("id, token").eq("staff_member_id", body.id).eq("status", "draft").maybeSingle()
        if (draftOnly) {
          const row = openDraft
            ? await supabase.from("chef_settlements").update({ ...figures, created_at: now, created_by: actor.alias }).eq("id", openDraft.id).select("id, token").single()
            : await supabase.from("chef_settlements").insert({ ...figures, staff_member_id: body.id, status: "draft", token, note: "已发对账单，待结清", created_by: actor.alias }).select("id, token").single()
          if (row.error) throw row.error
          return NextResponse.json({ ok: true, draft: true, settlementId: row.data.id, statementUrl: `https://invoice.realhibachi.com/chef/statement/${row.data.token}`, netCents: net, shifts: picked.length })
        }
        // 单场结的数和发出去那张整期单对不上了：那张作废，要的话重发。
        if (openDraft && only) await supabase.from("chef_settlements").update({ status: "void", token: null, note: "已作废（之后单场结过）" }).eq("id", openDraft.id)
        const settleFields = {
          ...figures,
          status: "settled",
          settled_at: now,
          method: str(body.method, 30) || null,
          note: [str(body.note, 400), early.length ? `其中 ${early.length} 场只结了工钱（提前）` : ""].filter(Boolean).join(" · ") || null,
        }
        // 整期结清：发过对账单的就结在那张上，师傅手里的链接不变，页面从"待结清"变"已结清"。
        const useDraft = openDraft && !only ? openDraft : null
        const { data: settlement, error } = useDraft
          ? await supabase.from("chef_settlements").update(settleFields).eq("id", useDraft.id).select("id, token").single()
          : await supabase.from("chef_settlements").insert({ ...settleFields, staff_member_id: body.id, token, created_by: actor.alias }).select("id, token").single()
        if (error) throw error
        // 全结的场：冻结当时的工钱和人头，之后改工价不影响历史。
        for (const x of ready) {
          await supabase
            .from("order_staff_assignments")
            .update({
              settled_at: now,
              settlement_id: settlement.id,
              pay_cents: x.payCents,
              guest_share: x.share,
              tables_cents: x.tablesCents,
              travel_cents: x.travelCents,
              prep_fee_cents: x.prepFeeCents,
              comp_breakdown: { counts: x.counts, tableHeads: x.tableHeads, setupPieces: x.setupPieces, miles: x.miles, ...(x.chefRule ? { chefRule: x.chefRule } : {}) },
              pay_settled_at: x.paySettledAt ?? now,
              pay_settled_cents: x.paySettledAt ? x.paySettledCents : x.payCents,
              updated_at: now,
            })
            .eq("id", x.assignmentId)
        }
        // 只结工钱的场：这场还没清，等派对办完确认收款方式再补差额。
        for (const x of early) {
          await supabase
            .from("order_staff_assignments")
            .update({ pay_settled_at: now, pay_settled_cents: x.payCents, pay_cents: x.payCents, guest_share: x.share, updated_at: now })
            .eq("id", x.assignmentId)
        }
        if (reimb.length) {
          const { error: e2 } = await supabase.from("chef_files").update({ status: "paid", settled_at: now, settlement_id: settlement.id }).in("id", reimb.map((f) => f.id))
          if (e2) throw e2
        }
        if (adjust.length) {
          const { error: e4 } = await supabase.from("chef_files").update({ status: "paid", settled_at: now, settlement_id: settlement.id }).in("id", adjust.map((f) => f.id))
          if (e4) throw e4
        }
        if (reviewRows2.length) {
          const { error: e3 } = await supabase.from("chef_review_bonuses").update({ settlement_id: settlement.id, settled_at: now }).in("id", reviewRows2.map((r) => r.id))
          if (e3) throw e3
        }
        await supabase.from("staff_members").update({ last_settled_at: today, updated_at: now }).eq("id", body.id)
        return NextResponse.json({
          ok: true,
          settlementId: settlement.id,
          token: settlement.token,
          statementUrl: `https://invoice.realhibachi.com/chef/statement/${settlement.token}`,
          fromDraft: !!useDraft,
          shifts: picked.length,
          prepaidOnly: early.length,
          payCents: pay,
          tablesCents: tables,
          travelCents: travel,
          prepFeeCents: prepFee,
          reviewCents: review,
          reimbCents,
          adjustCents,
          cashCents: cash,
          tipCents: tip,
          netCents: net,
        })
      }
      case "set_prep_note": {
        // 备货备注：老板写给后勤的话，印在这一单的备料单上（没写就不印）。
        if (!isUuid(body.order_id)) return NextResponse.json({ error: "order_id required" }, { status: 400 })
        const { error } = await supabase.from("orders").update({ prep_note: str(body.note, 300) || null }).eq("id", body.order_id)
        if (error) throw error
        return NextResponse.json({ ok: true })
      }
      case "set_difficulty": {
        // 难度小结（老板 2026-11-13）：1–5 分 + 一句话，只给内部看（订单弹窗、派单地图）。
        // source "ai" = 客服会话读聊天打的分；老板在弹窗或地图上改过的（owner）ai 不再覆盖。
        if (!isUuid(body.order_id)) return NextResponse.json({ error: "order_id required" }, { status: 400 })
        const score = body.score === null || body.score === undefined ? null : Math.round(Number(body.score))
        if (score !== null && !(score >= 1 && score <= 5)) return NextResponse.json({ error: "score must be 1-5" }, { status: 400 })
        const source = body.source === "ai" ? "ai" : "owner"
        const { data: cur } = await supabase.from("orders").select("difficulty_source").eq("id", body.order_id).maybeSingle()
        if (!cur) return NextResponse.json({ error: "order not found" }, { status: 404 })
        if (source === "ai" && (cur as { difficulty_source?: string | null }).difficulty_source === "owner") {
          return NextResponse.json({ ok: false, skipped: "owner", error: "老板改过这一单的难度，ai 不覆盖" })
        }
        const patch: Record<string, unknown> = {
          difficulty_score: score,
          difficulty_source: source,
          difficulty_by: str(body.by, 60) || (source === "ai" ? "desk" : "owner"),
          difficulty_at: new Date().toISOString(),
        }
        if (typeof body.note === "string") patch.difficulty_note = str(body.note, 800) || null
        const { error } = await supabase.from("orders").update(patch).eq("id", body.order_id)
        if (error) throw error
        return NextResponse.json({ ok: true, by: patch.difficulty_by, at: patch.difficulty_at, source })
      }
      case "set_dispatch_plan": {
        // 派工计划（老板 2026-10-17，Eileen 那单两台灶答应了没派）：这一单几位师傅、
        // 几台灶、站位怎么摆。老板定的覆盖规则；clear 回到按人头的规则。答应过客人的
        // 那条（promise）留在计划里，lint 拿它对照派工。lib/dispatch-plan.ts。
        if (!isUuid(body.order_id)) return NextResponse.json({ error: "order_id required" }, { status: 400 })
        const { data: ordRow } = await supabase.from("orders").select("id, order_no, event_start, guest_adult_count, guest_child_count, invoice_data, dispatch_plan").eq("id", body.order_id).maybeSingle()
        if (!ordRow) return NextResponse.json({ error: "order not found" }, { status: 404 })
        const existing = normalizeDispatchPlan((ordRow as { dispatch_plan?: unknown }).dispatch_plan)
        const heads = orderPaidHeads(ordRow as { invoice_data?: unknown; guest_adult_count?: number | null; guest_child_count?: number | null })
        let plan: DispatchPlan
        if (body.clear === true) {
          plan = { ...rulePlan(heads, now), promise: existing?.promise ?? null, stations_note: str(body.stations_note, 200) || null }
        } else {
          const chefs = body.chefs === undefined ? (existing?.chefs ?? rulePlan(heads).chefs) : int(body.chefs)
          const grills = body.grills === undefined ? (body.chefs === undefined ? (existing?.grills ?? chefs) : chefs) : int(body.grills)
          if (chefs < 1 || chefs > MAX_CHEFS || grills < 1 || grills > MAX_CHEFS) return NextResponse.json({ error: `chefs / grills must be 1-${MAX_CHEFS}` }, { status: 400 })
          plan = {
            chefs,
            grills,
            stations_note: body.stations_note === undefined ? (existing?.stations_note ?? null) : str(body.stations_note, 200) || null,
            source: "owner",
            promise: existing?.promise ?? null,
            heads,
            set_by: `workbench:${actor.alias}`,
            set_at: now,
          }
        }
        // 外包标记（lib/outsourced.ts）和学徒占位（lib/apprentices.ts）跟着计划走，不能被这次重写抹掉。
        const prevPlan = (ordRow as { dispatch_plan?: unknown }).dispatch_plan
        const stored = keepApprentices(prevPlan, keepOutsourcedMark(prevPlan, plan))
        const { error } = await supabase.from("orders").update({ dispatch_plan: stored, required_staff_count: plan.chefs, updated_at: now }).eq("id", body.order_id)
        if (error) throw error
        await supabase.from("order_events").insert({
          order_id: body.order_id,
          actor: `workbench:${actor.alias}`,
          action: "dispatch_plan_set",
          metadata: { source: plan.source, chefs: plan.chefs, grills: plan.grills, stations_note: plan.stations_note ?? null, was: existing ? { source: existing.source, chefs: existing.chefs, grills: existing.grills } : null },
        })
        // Lint right back, so the desk / dialog can show what the plan still lacks.
        const { data: asgRows } = await supabase.from("order_staff_assignments").select("assignment_role").eq("order_id", body.order_id).in("assignment_status", ACTIVE_ASSIGNMENT)
        const cooks = (asgRows ?? []).filter((a) => a.assignment_role !== HELPER_ROLE).length
        const helpers = (asgRows ?? []).length - cooks
        const lint = lintOrderStaffing({ ...(ordRow as OrderForPlan), dispatch_plan: stored }, { cooks, helpers })
        return NextResponse.json({ ok: true, plan, lint })
      }
      case "set_apprentices": {
        // 学徒占位（老板 2026-12-18，lib/apprentices.ts）：师傅自己带去的人，员工表里没有，只写名字和跟谁。
        // 整份名单换成传来的这几个（可以是空）。存在 orders.dispatch_plan.apprentices，不进派工名单：
        // 不算工钱、不分人头、不进结算、不分刷卡小费、不算份额，谁都不发短信。
        if (!isUuid(body.order_id)) return NextResponse.json({ error: "order_id required" }, { status: 400 })
        if (!Array.isArray(body.apprentices)) return NextResponse.json({ error: "apprentices: [{ name, with }]（可以是空）" }, { status: 400 })
        const { data: ordA } = await supabase.from("orders").select("id, event_start, guest_adult_count, guest_child_count, invoice_data, dispatch_plan").eq("id", body.order_id).maybeSingle()
        if (!ordA) return NextResponse.json({ error: "order not found" }, { status: 404 })
        const rawA = (ordA as { dispatch_plan?: unknown }).dispatch_plan
        const before = apprenticesOf(rawA)
        const after = nextApprentices(before, body.apprentices, now, `workbench:${actor.alias}`)
        if (!after) return NextResponse.json({ error: `一单最多 ${MAX_APPRENTICES} 个学徒` }, { status: 400 })
        // 外包单我们不去人，也就不挂学徒；拿掉照常可以。
        if (after.length > before.length && isOutsourced(ordA as { dispatch_plan?: unknown })) return NextResponse.json({ error: OUTSOURCED_REFUSAL, code: "outsourced" }, { status: 409 })
        const same = before.length === after.length && before.every((a, i) => a.name === after[i].name && a.with === after[i].with)
        const storedA = same ? rawA : withApprentices(rawA, after)
        if (!same) {
          const { error } = await supabase.from("orders").update({ dispatch_plan: storedA, updated_at: now }).eq("id", body.order_id)
          if (error) throw error
          await supabase.from("order_events").insert({
            order_id: body.order_id,
            actor: `workbench:${actor.alias}`,
            action: "apprentices_set",
            metadata: { apprentices: after.map((a) => ({ name: a.name, with: a.with })), was: before.map((a) => ({ name: a.name, with: a.with })) },
          })
        }
        const { data: asgA } = await supabase.from("order_staff_assignments").select("assignment_role").eq("order_id", body.order_id).in("assignment_status", ACTIVE_ASSIGNMENT)
        const cooksA = (asgA ?? []).filter((a) => a.assignment_role !== HELPER_ROLE).length
        const lintA = lintOrderStaffing({ ...(ordA as OrderForPlan), dispatch_plan: storedA }, { cooks: cooksA, helpers: (asgA ?? []).length - cooksA })
        return NextResponse.json({ ok: true, apprentices: apprenticesOf(storedA), unchanged: same, lint: lintA })
      }
      case "set_outsourced": {
        // 外包（老板 2026-11-18，lib/outsourced.ts）：这单卖给合作公司、他们去做。outsourced:true 标上，false 改回直营。
        // 标上时这单派的人（师傅和帮手）全部撤下，和排班图上把名字点掉一样（assign quiet）：只改名单，谁都不发短信；
        // 拿过备料单的人出现在日地图「通知改动」里，老板点了才通知。同时给合作方一个派对后两周内都能用的 invoice 链接
        // （/p/invoice/<token>；再标一次 token 不换，发出去的链接一直能用）。改回直营 = 标记和链接一起删掉，
        // 撤下的人不恢复，回日地图重新派。客人那边什么都不变。订单用 order_id，或者单号 order_no（RH-…）。
        const byNo = typeof body.order_no === "string" && /^RH-\d{8}-\d{4}$/.test(body.order_no.trim()) ? body.order_no.trim() : null
        if (!isUuid(body.order_id) && !byNo) return NextResponse.json({ error: "order_id（或 order_no RH-…）required" }, { status: 400 })
        if (typeof body.outsourced !== "boolean") return NextResponse.json({ error: "outsourced: true（交给合作公司）或 false（改回直营）" }, { status: 400 })
        const { data: ordO } = await supabase.from("orders").select("id, order_no, order_status, event_start, dispatch_plan").eq(isUuid(body.order_id) ? "id" : "order_no", isUuid(body.order_id) ? body.order_id : byNo).maybeSingle()
        if (!ordO) return NextResponse.json({ error: "order not found" }, { status: 404 })
        const oid = String((ordO as { id: string }).id)
        const rawPlan = (ordO as { dispatch_plan?: unknown }).dispatch_plan
        const was = outsourcedMark(rawPlan)
        if (body.outsourced === false) {
          if (!was) return NextResponse.json({ ok: true, orderId: oid, outsourced: false, already: true })
          // 指派的合作公司（lib/partner-settlement-server.ts）一起作废；已经和对方结过账的不能改回直营。
          const cleared = await assignPartner(supabase, oid, null, `workbench:${actor.alias}`)
          if (!cleared.ok) return NextResponse.json({ error: cleared.error }, { status: cleared.status })
          const { error } = await supabase.from("orders").update({ dispatch_plan: withOutsourcedMark(rawPlan, null), updated_at: now }).eq("id", oid)
          if (error) throw error
          await supabase.from("order_events").insert({ order_id: oid, actor: `workbench:${actor.alias}`, action: "outsourced_cleared", metadata: { was: { at: was.at, by: was.by } } })
          return NextResponse.json({ ok: true, orderId: oid, outsourced: false })
        }
        if (/cancel|void|refund/i.test(String((ordO as { order_status?: string | null }).order_status ?? ""))) return NextResponse.json({ error: "这单已经取消了" }, { status: 409 })
        const { data: onIt } = await supabase.from("order_staff_assignments").select("id, staff_member_id, assignment_role, assignment_status, settled_at, pay_settled_at, settlement_id").eq("order_id", oid).in("assignment_status", ACTIVE_ASSIGNMENT)
        // 已经开始、做完或结过账的场不能标外包：标了会把师傅的派工行取消，工钱从账里消失。
        if (!was) {
          const blocked = outsourceBlocker((ordO as { event_start?: string | null }).event_start ?? null, instantToWallIso(Date.now()), (onIt ?? []) as Array<{ assignment_status: string | null; settled_at: string | null; pay_settled_at: string | null; settlement_id: string | null }>)
          if (blocked) return NextResponse.json({ error: blocked, code: "finished" }, { status: 409 })
        }
        const note = str(body.note, 200) || was?.note || null
        const mark: OutsourcedMark = { at: was?.at ?? now, by: was?.by ?? `workbench:${actor.alias}`, invoice_token: was?.invoice_token ?? newInvoiceToken(), ...(note ? { note } : {}) }
        const changed = !was || was.at !== mark.at || was.invoice_token !== mark.invoice_token || (was.note ?? null) !== (mark.note ?? null)
        // 学徒占位（lib/apprentices.ts）跟着我们的师傅走：外包出去就一起拿掉，和撤人一样。
        const apprenticesOff = apprenticesOf(rawPlan)
        // 先标记再撤人：撤人失败了再点一次就行（这一步可以重复），反过来会留下一单没人也没标外包的。
        if (changed || apprenticesOff.length) {
          const { error } = await supabase.from("orders").update({ dispatch_plan: withApprentices(withOutsourcedMark(rawPlan, mark), []), updated_at: now }).eq("id", oid)
          if (error) throw error
        }
        // 外包给哪家（老板 2026-11-23）：partner_id 带了就顺手指派；没带就不动原来选的。
        if (isUuid(body.partner_id)) {
          const assigned = await assignPartner(supabase, oid, body.partner_id, `workbench:${actor.alias}`)
          if (!assigned.ok) return NextResponse.json({ error: assigned.error }, { status: assigned.status })
        }
        const off = (onIt ?? []) as Array<{ id: string; staff_member_id: string; assignment_role: string | null }>
        if (off.length) {
          const { error } = await supabase.from("order_staff_assignments").update({ assignment_status: "cancelled", updated_at: now }).in("id", off.map((a) => a.id))
          if (error) throw error
        }
        const offIds = Array.from(new Set(off.map((a) => a.staff_member_id)))
        const { data: offStaff } = offIds.length ? await supabase.from("staff_members").select("id, display_name, full_name").in("id", offIds) : { data: [] as Array<{ id: string; display_name: string | null; full_name: string | null }> }
        const offName = new Map((offStaff ?? []).map((s) => [String(s.id), String(s.display_name ?? s.full_name ?? "").trim() || "?"]))
        const removed = off.map((a) => ({ id: a.staff_member_id, name: offName.get(a.staff_member_id) ?? "?", role: a.assignment_role }))
        if (changed || off.length || apprenticesOff.length) {
          await supabase.from("order_events").insert({
            order_id: oid,
            actor: `workbench:${actor.alias}`,
            action: "outsourced_set",
            metadata: {
              ...(was ? { again: true } : {}),
              cancelled: off.length,
              removed,
              names: removed.map((r) => r.name),
              ...(apprenticesOff.length ? { apprentices_removed: apprenticesOff.map((a) => ({ name: a.name, with: a.with })) } : {}),
              ...(mark.note ? { note: mark.note } : {}),
            },
          })
        }
        return NextResponse.json({
          ok: true,
          orderId: oid,
          outsourced: true,
          ...(was ? { already: true } : {}),
          mark: { at: mark.at, by: mark.by, ...(mark.note ? { note: mark.note } : {}) },
          invoiceUrl: partnerInvoiceUrl(mark.invoice_token),
          cancelled: off.length,
          removed,
        })
      }
      case "set_logistics_owner": {
        // 订单弹窗里选"这单谁备货"：一单一个负责人。换人 = 把别人没结的勾去掉、给新的人勾上；
        // 选"未定" = 全去掉。已经结给别人的不动（钱付过了），直接拒绝。
        if (!isUuid(body.order_id)) return NextResponse.json({ error: "order_id required" }, { status: 400 })
        const next = isUuid(body.staff_member_id) ? body.staff_member_id : null
        const { data: cur } = await supabase.from("staff_order_pay").select("staff_member_id, settlement_id").eq("order_id", body.order_id)
        const paidElse = (cur ?? []).find((m) => m.settlement_id && m.staff_member_id !== next)
        if (paidElse) return NextResponse.json({ error: "这一单的备货工钱已经结给别人了，先到那位员工的结算记录里撤销再换人。" }, { status: 409 })
        if (next) {
          const { data: st } = await supabase.from("staff_members").select("id, role").eq("id", next).maybeSingle()
          if (!st || st.role !== "logistics") return NextResponse.json({ error: "选的不是后勤员工" }, { status: 400 })
        }
        let del = supabase.from("staff_order_pay").delete().eq("order_id", body.order_id).is("settlement_id", null)
        if (next) del = del.neq("staff_member_id", next)
        const { error: e0 } = await del
        if (e0) throw e0
        if (next) {
          const { error } = await supabase.from("staff_order_pay").upsert({ staff_member_id: next, order_id: body.order_id }, { onConflict: "staff_member_id,order_id", ignoreDuplicates: true })
          if (error) throw error
        }
        return NextResponse.json({ ok: true })
      }
      case "mark_logistics": {
        // 勾 / 取消"这一单是她做的"。结过的单不动。
        if (!isUuid(body.id) || !isUuid(body.order_id)) return NextResponse.json({ error: "id and order_id required" }, { status: 400 })
        if (body.on === false) {
          const { error } = await supabase.from("staff_order_pay").delete().eq("staff_member_id", body.id).eq("order_id", body.order_id).is("settlement_id", null)
          if (error) throw error
        } else {
          const { error } = await supabase.from("staff_order_pay").upsert({ staff_member_id: body.id, order_id: body.order_id }, { onConflict: "staff_member_id,order_id", ignoreDuplicates: true })
          if (error) throw error
        }
        return NextResponse.json({ ok: true })
      }
      case "settle_logistics": {
        // 后勤周结（每周日）：勾上的、到今天为止办了、还没结过的单 × 人头单价，加上
        // 已批准的报销。一单只结一次——只认 settlement_id 还空着的行，重复点不会付两遍。
        if (!isUuid(body.id)) return NextResponse.json({ error: "id required" }, { status: 400 })
        const { data: stRow } = await supabase.from("staff_members").select(STAFF_COLUMNS).eq("id", body.id).maybeSingle()
        const st = stRow as unknown as Staff | null
        if (!st || !isLogistics(st)) return NextResponse.json({ error: "这位不是后勤员工" }, { status: 400 })
        const todayL = ptToday()
        const ledger = await loadLogistics(supabase, st, todayL)
        const { data: reimbRows } = await supabase.from("chef_files").select("id, amount_cents").eq("staff_member_id", body.id).eq("kind", "receipt").eq("status", "approved")
        const reimb = reimbRows ?? []
        if (!ledger.open.length && !reimb.length) return NextResponse.json({ error: "没有待结的单" }, { status: 400 })
        const pay = sumCents(ledger.open)
        const reimbCents = reimb.reduce((a, f) => a + (f.amount_cents ?? 0), 0)
        const net = pay + reimbCents
        const { data: settlement, error } = await supabase
          .from("chef_settlements")
          .insert({
            staff_member_id: body.id,
            period_start: ledger.open[0]?.date ?? null,
            period_end: ledger.open[ledger.open.length - 1]?.date ?? null,
            shifts: ledger.open.length,
            pay_cents: pay,
            reimb_cents: reimbCents,
            cash_cents: 0,
            tip_cents: 0,
            tables_cents: 0,
            travel_cents: 0,
            review_cents: 0,
            lines: { v: 1, kind: "logistics", staff: nameOf(st), generatedAt: now, perHeadCents: ledger.perHeadCents, kidFactor: KID_HEAD_FACTOR, parties: ledger.open, reimb: { count: reimb.length, cents: reimbCents }, totals: { heads: sumHeads(ledger.open), payCents: pay, reimbCents, netCents: net } },
            token: null,
            net_cents: net,
            method: str(body.method, 30) || null,
            note: `后勤周结 · ${ledger.open.length} 单 · ${sumHeads(ledger.open)} 人头`,
            created_by: actor.alias,
          })
          .select("id")
          .single()
        if (error) throw error
        if (ledger.open.length) {
          // 冻结当时的人头和金额，之后发票再改不影响这次结算。
          for (const r of ledger.open) {
            const { error: e1 } = await supabase.from("staff_order_pay").update({ settlement_id: settlement.id, event_date: r.date, heads: r.heads, cents: r.cents }).eq("staff_member_id", body.id).eq("order_id", r.orderId).is("settlement_id", null)
            if (e1) throw e1
          }
        }
        if (reimb.length) {
          const { error: e2 } = await supabase.from("chef_files").update({ status: "paid", settled_at: now, settlement_id: settlement.id }).in("id", reimb.map((f) => f.id))
          if (e2) throw e2
        }
        await supabase.from("staff_members").update({ last_settled_at: todayL, updated_at: now }).eq("id", body.id)
        return NextResponse.json({ ok: true, settlementId: settlement.id, parties: ledger.open.length, heads: sumHeads(ledger.open), payCents: pay, reimbCents, netCents: net })
      }
      case "settle_reviews": {
        // 好评奖励每月一结（2026-09-28 用户定）：把没结过的逐条扫成一张
        // 独立对账单，不掺工钱和代收。月底点一次；每条都带原文链接可查。
        if (!isUuid(body.id)) return NextResponse.json({ error: "id required" }, { status: 400 })
        const { data: chefRow } = await supabase.from("staff_members").select("id, full_name, display_name").eq("id", body.id).maybeSingle()
        if (!chefRow) return NextResponse.json({ error: "not found" }, { status: 404 })
        const { data: pending } = await supabase
          .from("chef_review_bonuses")
          .select("id, platform, review_date, reviewer, has_photo, excerpt, url, cents")
          .eq("staff_member_id", body.id)
          .is("settlement_id", null)
          .order("review_date")
        const revs = pending ?? []
        if (!revs.length) return NextResponse.json({ error: "没有待结的好评——先在好评页签把提到他的评价记上。" }, { status: 400 })
        const total = revs.reduce((a, r) => a + (r.cents ?? 0), 0)
        const token = randomBytes(16).toString("base64url")
        const lines = {
          v: 1,
          kind: "reviews",
          chef: nameOf(chefRow as Staff),
          period: { start: revs[0].review_date, end: revs[revs.length - 1].review_date },
          generatedAt: now,
          rate: null,
          rules: { kidFactor: KID_HEAD_FACTOR, tablePerHeadCents: TABLE_CHAIR_PER_HEAD_CENTS, chairOnlyCents: CHAIR_ONLY_CENTS, tableOnlyCents: TABLE_ONLY_CENTS, travelFreeMiles: TRAVEL_FREE_MILES, travelBaseCents: TRAVEL_BASE_CENTS, travelPerMileCents: TRAVEL_PER_MILE_CENTS, reviewPlainCents: REVIEW_PLAIN_CENTS, reviewPhotoCents: REVIEW_PHOTO_CENTS },
          parties: [],
          reviews: revs.map((r) => ({ platform: r.platform, date: r.review_date, reviewer: r.reviewer, hasPhoto: r.has_photo, excerpt: r.excerpt, url: r.url ?? null, cents: r.cents })),
          reimb: { count: 0, cents: 0 },
          totals: { payCents: 0, tablesCents: 0, travelCents: 0, reviewCents: total, tipCents: 0, cashCents: 0, reimbCents: 0, netCents: total },
        }
        const { data: settlement, error } = await supabase
          .from("chef_settlements")
          .insert({
            staff_member_id: body.id,
            period_start: revs[0].review_date,
            period_end: revs[revs.length - 1].review_date,
            shifts: 0,
            pay_cents: 0,
            reimb_cents: 0,
            cash_cents: 0,
            tip_cents: 0,
            tables_cents: 0,
            travel_cents: 0,
            review_cents: total,
            lines,
            token,
            net_cents: total,
            method: str(body.method, 30) || null,
            note: `好评奖励月结 · ${revs.length} 条`,
            created_by: actor.alias,
          })
          .select("id")
          .single()
        if (error) throw error
        await supabase.from("chef_review_bonuses").update({ settlement_id: settlement.id, settled_at: now }).in("id", revs.map((r) => r.id))
        return NextResponse.json({ ok: true, settlementId: settlement.id, token, statementUrl: `https://invoice.realhibachi.com/chef/statement/${token}`, count: revs.length, reviewCents: total, netCents: total })
      }
      case "unsettle": {
        // 撤一张“好评月结”对账单：没有场次挂着的结算走这条——好评回到
        // 待结（回好评页签可改可重记），链接作废。
        if (!body.assignment_id && isUuid(body.settlement_id)) {
          const sid = body.settlement_id as string
          const { count } = await supabase.from("order_staff_assignments").select("id", { count: "exact", head: true }).eq("settlement_id", sid)
          if ((count ?? 0) > 0) return NextResponse.json({ error: "这张对账单挂着场次，请到对应场次上点撤销。" }, { status: 400 })
          await supabase.from("chef_settlements").update({ token: null, note: "已撤销（链接已作废）" }).eq("id", sid)
          await supabase.from("chef_review_bonuses").update({ settlement_id: null, settled_at: null }).eq("settlement_id", sid)
          await supabase.from("chef_files").update({ status: "approved", settled_at: null, settlement_id: null }).eq("settlement_id", sid).eq("status", "paid")
          // 后勤周结：那批单回到待结（还是勾着的）。
          await supabase.from("staff_order_pay").update({ settlement_id: null, heads: 0, cents: 0 }).eq("settlement_id", sid)
          return NextResponse.json({ ok: true })
        }
        if (!isUuid(body.assignment_id)) return NextResponse.json({ error: "assignment_id required" }, { status: 400 })
        const { data: cur } = await supabase.from("order_staff_assignments").select("settlement_id").eq("id", body.assignment_id).maybeSingle()
        const sid = (cur?.settlement_id as string | null) ?? null
        // 撤销要把冻结的钱全放回现算，否则这场会带着旧数字再结一次。
        const { error } = await supabase
          .from("order_staff_assignments")
          .update({ settled_at: null, settlement_id: null, pay_settled_at: null, pay_settled_cents: null, pay_cents: null, tables_cents: null, travel_cents: null, prep_fee_cents: null, comp_breakdown: null, updated_at: now })
          .eq("id", body.assignment_id)
        if (error) throw error
        if (sid) {
          // 那张对账单已经不再成立：链接作废（历史行保留做审计）。
          await supabase.from("chef_settlements").update({ token: null, note: "已撤销（链接已作废）" }).eq("id", sid)
          // 这单结算若已没有别的场，把跟着它结掉的好评和报销放回待结，
          // 否则那些钱会永远消失。
          const { count } = await supabase.from("order_staff_assignments").select("id", { count: "exact", head: true }).eq("settlement_id", sid)
          if ((count ?? 0) === 0) {
            await supabase.from("chef_review_bonuses").update({ settlement_id: null, settled_at: null }).eq("settlement_id", sid)
            await supabase.from("chef_files").update({ status: "approved", settled_at: null, settlement_id: null }).eq("settlement_id", sid).eq("status", "paid")
          }
        }
        return NextResponse.json({ ok: true })
      }
      case "approve_receipt":
      case "reject_receipt": {
        if (!isUuid(body.file_id)) return NextResponse.json({ error: "file_id required" }, { status: 400 })
        const status = action === "approve_receipt" ? "approved" : "rejected"
        const { error } = await supabase.from("chef_files").update({ status, approved_at: now, approved_by: actor.alias, note: str(body.note, 300) || undefined }).eq("id", body.file_id)
        if (error) throw error
        return NextResponse.json({ ok: true })
      }
      case "upload": {
        // Small files only (≤ 8 MB base64): receipts, doc photos, W-9 PDFs.
        if (!isUuid(body.id)) return NextResponse.json({ error: "id required" }, { status: 400 })
        const kind = str(body.kind, 20)
        if (!["receipt", "photo", "video", "food_card", "id_doc", "w9", "other"].includes(kind)) return NextResponse.json({ error: "bad kind" }, { status: 400 })
        const file = (body.file ?? null) as { name?: string; type?: string; data?: string } | null
        let storagePath: string | null = null
        let bytes = 0
        let contentType: string | null = null
        if (file?.data) {
          const buf = Buffer.from(file.data, "base64")
          if (buf.length > 8 * 1024 * 1024) return NextResponse.json({ error: "file too large (8 MB)" }, { status: 413 })
          bytes = buf.length
          contentType = str(file.type, 80) || "application/octet-stream"
          const safe = str(file.name, 80).replace(/[^A-Za-z0-9._-]+/g, "_") || "file"
          storagePath = `chef-files/${body.id}/${Date.now()}-${safe}`
          const { error: upErr } = await supabase.storage.from(BUCKET).upload(storagePath, buf, { contentType, upsert: false })
          if (upErr) throw upErr
        }
        const amount = kind === "receipt" ? Math.max(0, int(body.amount_cents, 0)) : null
        const { data, error } = await supabase
          .from("chef_files")
          .insert({
            staff_member_id: body.id,
            order_id: isUuid(body.order_id) ? body.order_id : null,
            kind,
            title: str(body.title, 120) || (file?.name ? str(file.name, 120) : null),
            storage_path: storagePath,
            content_type: contentType,
            bytes,
            amount_cents: amount,
            status: kind === "receipt" ? "pending" : "none",
            note: str(body.note, 300) || null,
            uploaded_by: `workbench:${actor.alias}`,
          })
          .select("id")
          .single()
        if (error) throw error
        return NextResponse.json({ ok: true, id: data.id })
      }
      case "delete_chef": {
        // Removes the chef and everything that is only theirs (files, reviews,
        // prep-sheet links, unsettled assignments). Payroll history must survive,
        // so a chef with settled shifts or settlements is refused: 停用 instead.
        if (!isUuid(body.id)) return NextResponse.json({ error: "id required" }, { status: 400 })
        const { data: s } = await supabase.from("staff_members").select("id").eq("id", body.id).maybeSingle()
        if (!s) return NextResponse.json({ error: "员工不存在" }, { status: 404 })
        const { count: settledShifts } = await supabase.from("order_staff_assignments").select("id", { count: "exact", head: true }).eq("staff_member_id", s.id).not("settled_at", "is", null)
        const { count: settlements } = await supabase.from("chef_settlements").select("id", { count: "exact", head: true }).eq("staff_member_id", s.id).eq("status", "settled")
        if ((settledShifts ?? 0) > 0 || (settlements ?? 0) > 0) {
          return NextResponse.json({ error: "这位员工有结算记录，不能删除；把状态改成「停用」即可" }, { status: 409 })
        }
        const { data: files } = await supabase.from("chef_files").select("storage_path").eq("staff_member_id", s.id)
        const paths = (files ?? []).map((f) => f.storage_path as string | null).filter((p): p is string => !!p)
        if (paths.length) await supabase.storage.from(BUCKET).remove(paths)
        await supabase.from("chef_sheet_links").delete().eq("staff_member_id", s.id)
        await supabase.from("order_staff_assignments").delete().eq("staff_member_id", s.id)
        // chef_files / chef_performance / chef_settlements / chef_feedback / staff_credentials cascade in the database.
        const { error } = await supabase.from("staff_members").delete().eq("id", s.id)
        if (error) throw error
        return NextResponse.json({ ok: true })
      }
      case "delete_file": {
        if (!isUuid(body.file_id)) return NextResponse.json({ error: "file_id required" }, { status: 400 })
        const { data: f } = await supabase.from("chef_files").select("storage_path, status").eq("id", body.file_id).maybeSingle()
        if (f?.status === "paid") return NextResponse.json({ error: "已结算的发票不能删" }, { status: 409 })
        if (f?.storage_path) await supabase.storage.from(BUCKET).remove([f.storage_path])
        const { error } = await supabase.from("chef_files").delete().eq("id", body.file_id)
        if (error) throw error
        return NextResponse.json({ ok: true })
      }
      default:
        return NextResponse.json({ error: "unknown action" }, { status: 400 })
    }
  } catch (e) {
    // Supabase errors are plain objects, not Error instances: read their message
    // instead of returning "[object Object]" to the workbench.
    const msg = e instanceof Error ? e.message : e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : String(e)
    console.error("[admin/chefs]", action, msg, e && typeof e === "object" && "details" in e ? (e as { details?: unknown }).details : "")
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

export type { AdminActor }
