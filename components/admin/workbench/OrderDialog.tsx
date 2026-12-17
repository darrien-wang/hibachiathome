"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { adminJson, AdminApiError } from "./api"
import { coolerSheetHtml, type CoolerParty } from "@/lib/cooler-sheet"
import { Chip, Dialog, DialogHead, Field, Kicker, Lines, PhoneIcon, Tag } from "./ui"
import { askConfirm, askPrompt, tell } from "./ask"
import {
  copyText,
  digits10,
  displayName,
  dowZh,
  eventParts,
  firstName,
  inDaysLabel,
  invoiceTravelFee,
  confirmState,
  CONFIRM_LABEL,
  CONFIRM_TAG_CLS,
  leadForOrder,
  md,
  money,
  operatorName,
  ORDER_EVENT_LABELS,
  prettyPhone,
  stageOf,
  STAGE_TAG_CLASS,
  stamp,
  type LeadRow,
  type OrderDetail,
  type OrderRow,
  type UpdateRequest,
  lockLabel,
  savedCardLabel,
  isPlainEnter,
} from "./helpers"
import type { ChefSummary, OrderAssignment } from "./chef-types"
import { PlannerPill, stepLabel, type PlannerSession } from "./planner-live"
import { DispatchPlanPanel } from "./DispatchPlanPanel"
import { CustomItemsPanel } from "./CustomItemsPanel"
import { SmsThreadPanel } from "@/components/admin/sms-thread-panel"
import { InvoiceArchivePanel } from "@/components/admin/invoice-archive-panel"
import { OrderPhotosPanel } from "@/components/admin/order-photos-panel"
import { PartyAlbumPanel } from "@/components/admin/party-album-panel"
import { describeSetup, findTheme, findVariant } from "@/config/table-themes"
import { ORDER_SOP_STEPS } from "@/lib/order-sop"
import type { WorkbenchSettings } from "@/lib/workbench-settings-shared"
import { DEFAULT_SALES_TAX_RATE, normalizePricingTerms, pricingTermsFor, type PricingTerms, zelleVenmoPriceOf } from "@/config/pricing-rules"
import { formatTaxRate } from "@/lib/sales-tax-rate"
import { customerNotesOf, noteSourceLabel } from "@/lib/customer-notes"
import { cancelDoneLines, cancelPlanLines } from "@/lib/order-cancel-lines"
import type { CancelOutcome } from "@/lib/order-cancel"
import { orderPaidHeads } from "@/lib/dispatch-plan-order"
import { headsText } from "@/lib/party-heads"
import { shareSplitText } from "@/lib/guest-share"
import { outsourcedMark, partnerInvoiceUrl } from "@/lib/outsourced"

// 尾款口径（决策日志 D-1006-05/06，2026-10-06）：10-06 起建的单一个标价两张账——现金 =
// 标价含税；刷卡 = 标价 + 派对地址的销售税 + 刷卡手续费 3%。两张账全由
// 发票引擎算（/api/admin/pay-link 的
// quote → 发票 balance 接口），工作台不拿常数税率重算；之前的单含税、刷卡 +4%。
// 对客话术按口径分两套；定下来之前（线索期）一个字不提税和付款方式。
export type OrderBills = {
  terms: PricingTerms
  /** 现金尾款（分）：押金已扣，含发票上已选的小费 */
  cashCents: number
  cardCents: number
  taxCents: number
  feeCents: number
  /** 如 "10.75%" */
  taxRateLabel: string
  /** 发票还没按派对地址定税率：税是按默认 9.5% 估的，先 Re-rate 再给客人 */
  taxEstimated: boolean
}

/** 这单按哪套口径：发票记了就听发票的，没记按建单时间。 */
function termsOfOrder(o: OrderRow): PricingTerms {
  const stored = o.invoice_data?.pricingTerms
  return typeof stored === "string" ? normalizePricingTerms(stored) : pricingTermsFor(o.created_at)
}

/** 发票 balance 接口的回包 → 两张账。字段缺一个就当没算出来（宁可不说，不能说错）。 */
function billsFromQuote(q: Record<string, unknown>): OrderBills | null {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null)
  if (!q.ok || !q.found) return null
  const terms = normalizePricingTerms(typeof q.pricingTerms === "string" ? q.pricingTerms : null)
  if (terms !== "v2_by_method") return null
  const cash = n(q.cashBalanceDue)
  const card = n(q.cardBalanceDue)
  const tax = n(q.salesTax)
  const fee = n(q.cardProcessingFee)
  if (cash == null || card == null || tax == null || fee == null) return null
  const rate = n(q.salesTaxRate)
  const c = (d: number) => Math.round(d * 100)
  return {
    terms,
    cashCents: c(cash),
    cardCents: c(card),
    taxCents: c(tax),
    feeCents: c(fee),
    taxRateLabel: formatTaxRate(rate ?? DEFAULT_SALES_TAX_RATE),
    taxEstimated: rate == null || q.salesTaxRateSource !== "address",
  }
}

/** Asked once, when the bill is itemised (owner 2026-10-06). */
const GRATUITY_QUESTION = "Would you like to add the 20% gratuity for your chef to the card, or tip them in person on the day?"

// 订单弹窗 · 售后：金额·收款 / Planner·派单 / 短信 / 记录.
// Orders are owned by the invoice app; this dialog reads them and acts
// through the admin routes (pay link, final payment, SOP, travel fee,
// update-request confirm/complete, chef assignment) and the SMS line.

const OPEN_REQUEST = new Set(["received", "confirmed_in_progress"])
type OTab = "money" | "planner" | "sms" | "records"
const OTABS: Array<[OTab, string]> = [
  ["money", "金额 · 收款"],
  ["planner", "Planner · 派单"],
  ["sms", "短信 · 邮件"],
  ["records", "记录"],
]

function plannerState(o: OrderRow, events: OrderDetail["events"] | null): { text: string; accent: boolean; at: string } {
  const saves = (events ?? []).filter((e) => e.action === "invoice_saved" || e.action === "invoice_update_submitted")
  const last = saves[0]
  const at = last ? stamp(last.created_at) : ""
  if (o.details_status !== "complete") return { text: "Planner 未填 · 客人还没选", accent: true, at }
  if (last) return { text: `细节已填 · 最后改动 ${at}`, accent: false, at }
  return { text: "细节已填", accent: false, at }
}

function renderChanges(summary: unknown): Array<{ field: string; from: string; to: string }> {
  if (Array.isArray(summary)) {
    return summary
      .map((c) => {
        if (c && typeof c === "object") {
          const r = c as Record<string, unknown>
          return { field: String(r.field ?? r.label ?? r.key ?? "—"), from: String(r.from ?? r.before ?? r.old ?? "—"), to: String(r.to ?? r.after ?? r.new ?? "—") }
        }
        return { field: String(c), from: "", to: "" }
      })
      .slice(0, 20)
  }
  if (summary && typeof summary === "object") {
    return Object.entries(summary as Record<string, unknown>)
      .map(([k, v]) => {
        if (v && typeof v === "object" && !Array.isArray(v)) {
          const r = v as Record<string, unknown>
          return { field: k, from: String(r.from ?? r.before ?? "—"), to: String(r.to ?? r.after ?? JSON.stringify(v)) }
        }
        return { field: k, from: "", to: typeof v === "string" ? v : JSON.stringify(v) }
      })
      .slice(0, 20)
  }
  return summary ? [{ field: "改动", from: "", to: String(summary) }] : []
}

function customerEventTime(iso: string | null): string {
  const p = eventParts(iso)
  if (!p) return ""
  const d = new Date(p.ms)
  const day = d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })
  const h12 = p.hour % 12 || 12
  return `${day} at ${h12}:${String(p.minute).padStart(2, "0")}${p.hour >= 12 ? "pm" : "am"}`
}

type EmailTemplate = "details" | "balance" | "thanks"
const EMAIL_TEMPLATES: Array<{ id: EmailTemplate; label: string }> = [
  { id: "details", label: "收细节" },
  { id: "balance", label: "确认 + 尾款" },
  { id: "thanks", label: "活动后致谢" },
]

function buildEmail(o: OrderRow, t: EmailTemplate, s: WorkbenchSettings, bills: OrderBills | null = null): { subject: string; body: string } {
  const first = firstName(o.customer_name)
  const hi = `Hi${first ? " " + first : ""},`
  const when = customerEventTime(o.event_start)
  const guests = (o.guest_adult_count ?? 0) + (o.guest_child_count ?? 0)
  const where = o.event_address ? ` at ${o.event_address}` : ""
  const line = when ? `Your hibachi party is set for ${when}${where}${guests ? ` for ${guests} guests` : ""}.` : `Your hibachi party is confirmed${where}.`
  const bal = o.balance_due_cents ?? 0
  const payUrl = `https://www.realhibachi.com/pay?o=${o.id}`
  // v2: the two bills itemised, from the invoice engine; until they load (or
  // when the engine is unreachable) the cash figure alone, never a guess.
  const balanceLine =
    termsOfOrder(o) !== "v2_by_method"
      ? `Your remaining balance is ${money(bal)}, due on the day of the party - cash to your chef or card both work (card adds 4%).`
      : bills
        ? [
            "Your remaining balance is due on the day of the party. Two ways to pay:",
            `- Cash to your chef: ${money(bills.cashCents)}`,
            `- Card: ${money(bills.cardCents)} (${money(bills.cashCents)} + sales tax (${bills.taxRateLabel}) ${money(bills.taxCents)} + card processing (3%) ${money(bills.feeCents)}) - ${payUrl}`,
            "",
            GRATUITY_QUESTION,
          ].join("\n")
        : `Your remaining balance is ${money(bal)} in cash to your chef on the day of the party. If you'd rather pay by card, text us and we'll send the exact figure.`
  const sign = `\n\n${s.business.agent_name}\n${s.business.brand} · www.realhibachi.com\n${s.business.support_email} · ${s.business.support_phone}`
  if (t === "details")
    return {
      subject: `Your hibachi party - a few details to lock in (${o.order_no ?? ""})`,
      body: `${hi}\n\n${line}\n\nTo get everything ready, could you send me:\n- the exact address (and gate code / parking notes if any)\n- final headcount, adults and kids\n- each guest's two proteins (chicken, steak, shrimp, salmon, scallops, tofu...) - or use the party planner link and let everyone pick their own\n- any allergies\n\nReply here or text ${s.business.support_phone} anytime.${sign}`,
    }
  if (t === "balance")
    return {
      subject: `You're confirmed - ${eventParts(o.event_start) ? `${md(eventParts(o.event_start)!.ymd)} ` : ""}hibachi party (${o.order_no ?? ""})`,
      body: `${hi}\n\n${line}\n\n${bal > 0 ? balanceLine : "Your balance is settled - nothing more to pay."}\n\nYour chef will be confirmed by name before the party and arrives about 10 minutes before start time with the grill and fresh ingredients. See you soon!${sign}`,
    }
  return {
    subject: `Thank you from ${s.business.brand}!`,
    body: `${hi}\n\nThank you for having us at your party - we hope everyone loved the show! If you have 30 seconds, a Google review would mean the world to our small team: ${s.business.review_url || "https://www.realhibachi.com"}\n\nAnd if you caught any photos or videos, we'd love to see them - just reply here.${sign}`,
  }
}

export function OrderDialog({
  adminKey,
  orderId,
  orders,
  leads,
  chefs,
  assignments,
  live,
  clarityProject,
  settings,
  viewerRole,
  onClose,
  onChanged,
  onOpenLead,
  onOpenChef,
  onCall,
}: {
  adminKey: string
  orderId: string
  orders: OrderRow[]
  leads: LeadRow[]
  chefs: ChefSummary[]
  assignments: OrderAssignment[]
  /** This order's planner session, if anyone touched it lately. */
  live?: PlannerSession
  clarityProject: string
  settings: WorkbenchSettings
  viewerRole: "owner" | "agent" | null
  onClose: () => void
  onChanged: () => Promise<void> | void
  onOpenLead: (leadId: string) => void
  onOpenChef: (id: string) => void
  onCall: (phone: string) => void
}) {
  const [detail, setDetail] = useState<OrderDetail | null>(null)
  const [tab, setTab] = useState<OTab | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [insert, setInsert] = useState<{ text: string; nonce: number } | null>(null)
  const [emailTpl, setEmailTpl] = useState<EmailTemplate | null>(null)
  const [emailDraft, setEmailDraft] = useState({ subject: "", body: "" })
  const [team, setTeam] = useState<string[] | null>(null)
  const [sheet, setSheet] = useState<{ url: string; text: string } | null>(null)
  // An address the customer texted, offered when the order still has none.
  const [addrHint, setAddrHint] = useState<{ address: string; via: string } | null>(null)
  const [addrBusy, setAddrBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const d = await adminJson<OrderDetail & { ok: boolean }>(adminKey, `/api/admin/orders?id=${encodeURIComponent(orderId)}`)
      setDetail({ order: d.order, payments: d.payments ?? [], events: d.events ?? [], updateRequests: d.updateRequests ?? [] })
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "读取失败")
    }
  }, [adminKey, orderId])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    let alive = true
    adminJson<{ suggestion: { address: string; via: string } | null }>(adminKey, `/api/admin/order-address?orderId=${encodeURIComponent(orderId)}`)
      .then((d) => { if (alive) setAddrHint(d.suggestion ?? null) })
      .catch(() => {})
    return () => { alive = false }
  }, [adminKey, orderId, detail?.order?.event_address])

  // （hooks 要在下面 `if (!o) return` 之前。）
  // 备货负责人：这一单哪位后勤备货。和员工 → 结算页的勾是同一份数据（staff_order_pay），
  // 备货单上印这个名字，人头工钱也算给他。
  const logiStaff = chefs.filter((c) => c.role === "logistics" && c.status === "active")
  const [logiOwner, setLogiOwner] = useState<{ staffId: string; settled: boolean } | null | undefined>(undefined)
  // 备货备注：印在这一单的备料单上，写了才印。
  const [prepNote, setPrepNote] = useState("")
  const [prepNoteSaved, setPrepNoteSaved] = useState("")
  useEffect(() => {
    let dead = false
    setLogiOwner(undefined)
    void adminJson<{ owners: Array<{ staffId: string; settled: boolean }>; prepNote?: string; difficulty?: { score: number | null; note: string | null; by: string | null; at: string | null } }>(adminKey, `/api/admin/chefs?logi_order=${orderId}`)
      .then((r) => {
        if (!dead) {
          setLogiOwner(r.owners[0] ?? null)
          setPrepNote(r.prepNote ?? "")
          setPrepNoteSaved(r.prepNote ?? "")
          const df = r.difficulty
          setDiff({ score: df?.score ?? null, note: df?.note ?? "", by: df?.by ?? null, at: df?.at ?? null })
          setDiffNoteSaved(df?.note ?? "")
        }
      })
      .catch(() => {
        if (!dead) setLogiOwner(null)
      })
    return () => {
      dead = true
    }
  }, [adminKey, orderId])
  const o = detail?.order ?? orders.find((x) => x.id === orderId) ?? null
  const openReqs = (detail?.updateRequests ?? []).filter((r) => OPEN_REQUEST.has(r.status))
  // One card, not one per edit (owner 2026-09-28). A customer who opens the
  // planner twice leaves two rows, and confirming each one notifies the chef
  // twice and texts the customer twice about "the new amount". What staff need
  // is the net change since we last confirmed anything: oldest `from`, newest
  // `to`, and fields that ended up where they started are dropped entirely -
  // Daria's notes went out and came back, which is not a change to act on.
  const mergedReq = useMemo(() => {
    const ordered = [...openReqs].sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")))
    const byField = new Map<string, { field: string; from: string; to: string }>()
    for (const r of ordered) {
      for (const c of renderChanges(r.change_summary)) {
        const prev = byField.get(c.field)
        byField.set(c.field, prev ? { ...prev, to: c.to } : c)
      }
    }
    return {
      count: ordered.length,
      latestAt: ordered.length ? ordered[ordered.length - 1].created_at : null,
      anyUnreviewed: ordered.some((r) => r.status === "received"),
      changes: [...byField.values()].filter((c) => c.from !== c.to),
      messages: ordered.filter((r) => r.customer_message).map((r) => ({ id: r.id, at: r.created_at, text: r.customer_message as string })),
      all: ordered,
    }
  }, [openReqs])
  // v2 单的两张账（现金 / 刷卡），发票引擎现算：对客的尾款邮件、
  // 提醒短信、固定金额链接的默认数都从这里拿，工作台自己不算税。
  const [bills, setBills] = useState<OrderBills | null>(null)
  useEffect(() => {
    let alive = true
    setBills(null)
    adminJson<Record<string, unknown>>(adminKey, "/api/admin/pay-link", { body: { action: "quote", orderId } })
      .then((q) => {
        if (alive) setBills(billsFromQuote(q))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [adminKey, orderId, o?.balance_due_cents, o?.invoice_revision])
  // Land on 派单/Planner when the customer changed something (comp: orderTab = changed ? 'planner' : 'money').
  useEffect(() => {
    if (detail && tab === null) setTab(openReqs.length > 0 ? "planner" : "money")
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail])
  // Key this on the ids, not on the array. `assignments` arrives from the
  // workbench as `data.assignments[orderId] ?? []`, so an order with nobody on
  // it yet gets a brand new array on every parent render - and the workbench
  // polls. Watching the array's identity, this effect fired on each of those
  // and threw away the chef the user had just clicked, so picking a chef only
  // ever failed on the orders that had none, which is exactly when you need to
  // (owner, 2026-10-05: "我这次又是选人选不上"). orderId stays in the deps
  // because two unassigned orders share the same empty id list.
  const assignedIds = assignments.map((a) => a.staffId).join(",")
  useEffect(() => {
    setTeam(assignedIds ? assignedIds.split(",") : [])
  }, [assignedIds, orderId])
  useEffect(() => {
    setSheet(null)
  }, [orderId])

  const lead = useMemo(() => (o ? leadForOrder(o, leads) : null), [o, leads])
  // 难度小结（老板 2026-11-13）：1–5 分 + 一句话，哪种客人挑剔、哪场要派熟手。
  // 订单弹窗右栏原来的"客户自付 / 固定金额链接"很少用，换成这个。
  // hook 要待在下面那个 `if (!o) return` 之前（同上：hook 数量要对得上）。
  const [diff, setDiff] = useState<{ score: number | null; note: string; by: string | null; at: string | null }>({ score: null, note: "", by: null, at: null })
  const [diffNoteSaved, setDiffNoteSaved] = useState("")
  // 日期待定的单定日期用（同样要在 `if (!o) return` 之前）。
  const [holdDate, setHoldDate] = useState("")
  const [holdTime, setHoldTime] = useState("")
  const now = Date.now()

  if (!o) {
    return (
      <Dialog onClose={onClose} width={920}>
        <DialogHead title="订单" onClose={onClose} />
        <div className="dialog-col">{msg ? <div className="notice danger">{msg}</div> : <div className="empty">读取中…</div>}</div>
      </Dialog>
    )
  }

  const ev = eventParts(o.event_start)
  // 日期待定（2026-10-04）：付了押金、日期没定，日期被拿掉了，原来的日期在 date_hold。
  const hold = !ev && o.order_status !== "cancelled" ? (((o.source_metadata ?? {}) as Record<string, unknown>).date_hold as { previous_start?: string; note?: string } | undefined) ?? null : null
  const heldEv = hold?.previous_start ? eventParts(hold.previous_start) : null
  const stage = stageOf(o, now)
  const pstate = plannerState(o, detail?.events ?? null)
  const first = firstName(o.customer_name)
  const deposit = (detail?.payments ?? []).find((p) => p.type === "deposit")
  const otherPaid = Math.max(0, (o.amount_paid_total_cents ?? 0) - (o.deposit_paid_total_cents ?? 0))
  const guests = orderPaidHeads(o)
  // 外包（老板 2026-11-18，lib/outsourced.ts）：合作公司做，不派师傅；给合作方的是 invoice 链接。
  const outMark = outsourcedMark(o.dispatch_plan)
  const partnerLink = partnerInvoiceUrl(outMark?.invoice_token)
  const chefLabel = outMark && !assignments.length ? "外包（合作公司做）" : assignments.length ? assignments.map((a) => a.name).join(" + ") : "未派"
  // 派工上记了和平分不一样的人头（老板 2026-12-15 Steven / Sisi 26 / 15，lib/guest-share.ts）：写怎么拆的，不写"平分"。
  const splitText = shareSplitText(assignments.map((a) => ({ id: a.assignmentId, guestShare: a.share, name: a.name })), (o.guest_adult_count ?? 0) + (o.guest_child_count ?? 0))
  const chefNote = assignments.length > 1 ? (splitText ? `${assignments.length} 位师傅 · 人头 ${splitText}` : `${assignments.length} 位师傅 · 人头平分 ${headsText(Math.round((guests / assignments.length) * 10) / 10)} 人/位`) : ""
  const teamDirty = team !== null && (team.length !== assignments.length || team.some((id) => !assignments.find((a) => a.staffId === id)))
  const removedFromTeam = team === null ? [] : assignments.filter((a) => !team.includes(a.staffId)).map((a) => a.name)
  const addedToTeam = team === null ? [] : team.filter((id) => !assignments.some((a) => a.staffId === id)).map((id) => chefs.find((c) => c.id === id)?.name ?? "新派的师傅")
  const curTab: OTab = tab ?? "money"
  const goTab = (t: OTab) => {
    if (t !== "sms") setInsert(null)
    setTab(t)
  }
  const toSms = (text: string) => {
    setInsert({ text, nonce: Date.now() })
    setTab("sms")
  }

  const call = async <T,>(label: string, fn: () => Promise<T>): Promise<T | null> => {
    setBusy(label)
    setMsg(null)
    try {
      return await fn()
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "操作失败")
      return null
    } finally {
      setBusy(null)
    }
  }

  // 改成日期待定：订单、押金都留着，日期拿掉（日历、日地图、备货、档期都按日期取单）。
  const putOnHold = async () => {
    if (!ev || busy) return
    const ok = await askConfirm({
      title: "改成日期待定",
      message: `${first || "客人"}付了押金，但日期还没定。\n\n这单会从日历、日地图、备货和档期里拿掉，订单和押金都留着；原定 ${md(ev.ymd)} ${ev.hm} 记下来，发票上的日期也先清掉。客人定了日期，回到这里填。${assignments.length ? `\n\n已派的师傅（${assignments.map((a) => a.name).join("、")}）不会自动撤下，记得跟他说一声。` : ""}`,
      okLabel: "改成日期待定",
    })
    if (!ok) return
    await call("hold", async () => {
      await adminJson(adminKey, "/api/admin/orders/date-hold", { body: { orderId: o.id, action: "hold" } })
      await Promise.all([load(), onChanged()])
    })
  }
  const setHeldDate = () =>
    call("hold", async () => {
      if (!holdDate) throw new Error("先选日期")
      await adminJson(adminKey, "/api/admin/orders/date-hold", { body: { orderId: o.id, action: "set_date", date: holdDate, time: holdTime } })
      setHoldDate("")
      setHoldTime("")
      await Promise.all([load(), onChanged()])
    })

  // 取消订单（2026-11-11，D-1111-03）：以前只能手写 SQL。先问原因（必填，记在订单和线索上），
  // 再让服务器空跑一遍，把会发生什么——给哪位师傅发什么短信、线索怎么动、48 小时内的取消费
  // 提示——原样摆出来，确认了才真取消。不给客人发任何消息，不扣款不退款。
  const cancelThisOrder = async () => {
    if (busy) return
    const typed = await askPrompt({
      title: "取消订单",
      message: `取消 ${first || "客人"}${ev ? ` ${md(ev.ymd)} ${ev.hm}` : ""} 这一单。\n\n取消原因（必填，会记在订单和线索上）：`,
      placeholder: "例如：客人 11/11 短信说家里有事，不办了",
      okLabel: "下一步",
    })
    if (typed == null) return
    const reason = typed.trim()
    if (reason.length < 2) {
      void tell({ title: "没有取消", message: "取消原因必填。" })
      return
    }
    await call("cancel", async () => {
      const plan = await adminJson<CancelOutcome>(adminKey, "/api/admin/orders/cancel", { body: { orderId: o.id, reason, dryRun: true } })
      if (plan.nothingToDo) {
        void tell({ title: "已经取消过了", message: cancelPlanLines(plan).join("\n") })
        return
      }
      if (!(await askConfirm({ title: "确认取消订单", message: cancelPlanLines(plan).join("\n"), okLabel: "取消订单", cancelLabel: "先不取消", danger: true }))) return
      const done = await adminJson<CancelOutcome>(adminKey, "/api/admin/orders/cancel", { body: { orderId: o.id, reason } })
      await Promise.all([load(), onChanged()])
      void tell({ title: "订单已取消", message: cancelDoneLines(done).join("\n") })
    })
  }

  // 「这条不回了」：把水位线推到现在，手机和巡检都不再提醒这一刻之前的消息。
  // 唯一实现在 /api/admin/leads（lib/lead-hold.ts 读它），这里只是第二个入口。
  const ackReplies = async () => {
    if (!lead || busy) return
    setBusy("ack")
    try {
      await adminJson(adminKey, "/api/admin/leads", { method: "PATCH", body: { leadId: lead.id, action: "ack_replies" } })
    } catch (e) {
      void tell({ title: "没标上", message: e instanceof Error ? e.message : "操作失败" })
    } finally {
      setBusy(null)
    }
  }

  const sendSms = async (phone: string, body: string) => {
    const leadId = lead && digits10(lead.phone) === digits10(phone) ? lead.id : undefined
    try {
      await adminJson(adminKey, "/api/admin/sms-thread", { body: { phone, body, leadId } })
    } catch (e) {
      if (e instanceof AdminApiError && e.status === 409 && e.data.brake && (await askConfirm({ title: "短信刹车", message: `${e.message}。\n\n仍然发送？`, okLabel: "仍然发送" }))) {
        await adminJson(adminKey, "/api/admin/sms-thread", { body: { phone, body, leadId, force: true } })
      } else throw e
    }
  }

  const plannerLink = async (): Promise<string> => {
    const d = await adminJson<{ ok: boolean; url?: string; error?: string }>(adminKey, "/api/admin/planner-link", { body: { email: o.customer_email ?? "", phone: o.customer_phone ?? "", booked: true } })
    if (!d.ok || !d.url) throw new Error(d.error ?? "planner 链接失败")
    return d.url
  }


  // 只看不改：拿订单上存的发票数据现铸一个 30 分钟的 token 打开。发票会改，
  // 所以每次现铸，看到的永远是当前这版；要看发给客户的那版用"已发送的发票"。
  // 备料单：给后勤（张阿姨）打印的那张——只有这一单要放进保温箱的东西，大字中文，
  // 没有客户信息和价格（老板 2026-10-11：不要单独一个页签，一个按钮点开就能打印）。
  // 窗口要在点击当下就开，等接口回来再开会被浏览器当弹窗拦掉。
  const v2Terms = termsOfOrder(o) === "v2_by_method"
  const saveDifficulty = async (score: number | null, note: string) => {
    try {
      const r = await adminJson<{ ok: boolean; error?: string; by?: string | null; at?: string | null }>(adminKey, "/api/admin/chefs", { body: { action: "set_difficulty", order_id: orderId, score, note: note.trim(), by: operatorName() } })
      if (!r.ok) throw new Error(r.error ?? "没存上")
      setDiff({ score, note: note.trim(), by: r.by ?? null, at: r.at ?? null })
      setDiffNoteSaved(note.trim())
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "难度没存上")
    }
  }
  const savePrepNote = async () => {
    if (prepNote.trim() === prepNoteSaved.trim()) return
    try {
      const r = await adminJson<{ ok: boolean; error?: string }>(adminKey, "/api/admin/chefs", { body: { action: "set_prep_note", order_id: orderId, note: prepNote.trim() } })
      if (!r.ok) throw new Error(r.error ?? "没存上")
      setPrepNoteSaved(prepNote.trim())
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "备货备注没存上")
    }
  }
  const saveLogiOwner = async (staffId: string) => {
    setBusy("logi")
    setMsg(null)
    try {
      const r = await adminJson<{ ok: boolean; error?: string }>(adminKey, "/api/admin/chefs", { body: { action: "set_logistics_owner", order_id: orderId, staff_member_id: staffId || null } })
      if (!r.ok) throw new Error(r.error ?? "没存上")
      setLogiOwner(staffId ? { staffId, settled: false } : null)
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "备货负责人没存上")
    } finally {
      setBusy(null)
    }
  }

  const openCoolerSheet = async () => {
    const w = window.open("", "_blank")
    setBusy("cooler")
    try {
      await savePrepNote()
      const r = await adminJson<{ orders: Array<{ cooler?: CoolerParty }> }>(adminKey, `/api/admin/prep?orders=${o.id}`)
      const parties = r.orders.map((x) => x.cooler).filter((c): c is CoolerParty => !!c)
      const html = coolerSheetHtml(ev?.ymd ?? new Date().toISOString().slice(0, 10), parties, parties[0]?.owner ?? null)
      if (w) {
        w.document.open()
        w.document.write(html)
        w.document.close()
      } else {
        const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }))
        window.location.assign(url)
      }
    } catch (e) {
      w?.close()
      setMsg(e instanceof Error ? e.message : "备料单打不开")
    } finally {
      setBusy(null)
    }
  }

  const viewInvoice = () =>
    call("viewinv", async () => {
      const w = window.open("", "_blank")
      try {
        const d = await adminJson<{ ok: boolean; url?: string; error?: string }>(adminKey, "/api/admin/invoice-preview", {
          body: { orderId: o.id },
        })
        if (!d.ok || !d.url) throw new Error(d.error ?? "打不开发票")
        if (w) w.location.href = d.url
        else window.open(d.url, "_blank")
      } catch (e) {
        w?.close()
        throw e
      }
    })


  // Acts on every open request at once, so the chef is notified once and the
  // customer is texted once however many times they edited (owner 2026-09-28).
  const requestAction = (rs: UpdateRequest[], action: "confirm" | "complete") =>
    call(`${action}:${rs.map((r) => r.id).join(",")}`, async () => {
      const targets = action === "confirm" ? rs.filter((r) => r.status === "received") : rs
      if (targets.length === 0) return
      if (action === "complete" && !(await askConfirm({ title: "完成改单", message: `标记为已更新并通知师傅？${targets.length > 1 ? `${targets.length} 条改动一起处理，` : ""}发票系统会给客人发确认。`, okLabel: "标记并通知" }))) return
      for (const r of targets) {
        const d = await adminJson<{ ok?: boolean; error?: string }>(adminKey, "/api/admin/orders/update-request-action", { body: { requestId: r.id, action, operator: operatorName() } })
        if (d.ok === false) throw new Error(d.error ?? "失败")
      }
      await Promise.all([load(), onChanged()])
    })

  const travel = invoiceTravelFee(o.invoice_data)
  const customerNotes = customerNotesOf(o.invoice_data)

  // 发备料单。2026-11-13 起每位师傅一场一条链接（老板：「能不能以后就在原链接上更新，然后给提示呢」）：
  // 他手里有能打开的，发票应用在那条上更新、短信发同一个网址，改了什么印在他页面最上面；一条都没有才新开。
  // 返回里的 resent = 他原来就有一条（11-11 到 11-13 那段是「被这条换掉了」，现在是「原链接更新了」）。
  const sendSheet = (staffId: string, name: string) =>
    call(`sheet:${staffId}`, async () => {
      if (!(await askConfirm({ title: "发备料单", message: `把 ${ev ? `${md(ev.ymd)} ${ev.hm}` : "这场"} 的备料单短信发给 ${name}？他之前收到过的话，还是原来那条链接，更新成订单现在的样子，改了什么在他页面最上面。链接在派对结束 6 小时后失效。`, okLabel: "发送" }))) return
      const d = await adminJson<{ ok: boolean; url?: string; resent?: boolean; error?: string; sms?: { delivered?: boolean; error?: string } }>(adminKey, "/api/admin/chefs", {
        body: { action: "send_sheet", order_id: o.id, staff_member_id: staffId },
      })
      if (!d.ok || !d.url) throw new Error(d.error ?? "发送失败")
      const why = d.sms?.error === "staff_has_no_phone" ? "这位师傅没存手机号" : d.sms?.error === "sms_skipped" ? "没走短信" : d.sms?.error || "未知原因"
      setSheet({
        url: d.url,
        text: d.sms?.delivered ? `已短信发给 ${name}${d.resent ? "（还是他原来那条链接，已更新）" : ""}` : `链接好了，但短信没发出去（${why}）——自己把链接发给 ${name}。`,
      })
      await load()
    })

  const saveTeam = () =>
    call("assign", async () => {
      const d = await adminJson<{ ok: boolean; error?: string; notice?: string; sheetNotice?: string }>(adminKey, "/api/admin/chefs", { body: { action: "assign", order_id: o.id, staff_member_ids: team ?? [] } })
      if (!d.ok) throw new Error(d.error ?? "派单失败")
      await Promise.all([load(), onChanged()])
      // 被换下、拿过备料单的师傅：服务器已经发了「不用去了」并作废他的备料单。这单的备料单已经发出去过的话，
      // 换上来的人当场收到自己的备料单（老板 2026-11-12 D-1112-01，不问、不等）。这里说一声发给了谁、
      // 谁没发到——没发到的已经进了收件箱。
      setMsg(["派单已保存", d.notice, d.sheetNotice].filter(Boolean).join(" · "))
    })

  const sendEmail = () =>
    call("email", async () => {
      if (!o.customer_email) throw new Error("没有邮箱")
      if (!(await askConfirm({ title: "发邮件", message: `从 ${settings.business.support_email} 发给 ${o.customer_email}？\n\n${emailDraft.subject}`, okLabel: "发送" }))) return
      const d = await adminJson<{ ok: boolean; error?: string }>(adminKey, "/api/admin/send-followup", { body: { to: o.customer_email, subject: emailDraft.subject, text: emailDraft.body, leadId: lead?.id } })
      if (!d.ok) throw new Error(d.error ?? "发送失败")
      await adminJson(adminKey, "/api/admin/orders/email-sent", { body: { orderId: o.id, to: o.customer_email, subject: emailDraft.subject, operator: operatorName() } })
      setEmailTpl(null)
      await load()
    })

  const openInvoiceTool = () => {
    const p = new URLSearchParams()
    if (o.customer_phone) p.set("phone", o.customer_phone.replace(/\D/g, ""))
    if (o.customer_email) p.set("email", o.customer_email)
    window.open(`${settings.business.invoice_tool_url.replace(/\/$/, "")}/?${p.toString()}`, "_blank", "noopener")
  }

  const smsChips = [
    { id: "confirm", label: "开席前确认", body: ORDER_SOP_STEPS.find((s) => s.id === "w_confirm48")!.build({ chefName: assignments[0]?.name ?? settings.business.chef_default_name }) },
    {
      id: "balance",
      label: "尾款提醒",
      body: !v2Terms
        ? `${settings.business.brand}: quick reminder for ${ev ? md(ev.ymd) : "your party"} - the balance is ${money(o.balance_due_cents)} and is due on the day (cash to your chef, or card with 4%). Text here if you'd like a card link.`
        : bills
          ? `${settings.business.brand}: quick reminder for ${ev ? md(ev.ymd) : "your party"} - your balance is ${money(bills.cashCents)} cash to your chef, or ${money(bills.cardCents)} by card (${money(bills.cashCents)} + ${money(bills.taxCents)} sales tax + ${money(bills.feeCents)} card processing). ${GRATUITY_QUESTION}`
          : `${settings.business.brand}: quick reminder for ${ev ? md(ev.ymd) : "your party"} - your balance is ${money(o.balance_due_cents)} in cash to your chef, due on the day. Text here if you'd like the card figure.`,
    },
    { id: "review", label: "邀评", body: ORDER_SOP_STEPS.find((s) => s.id === "w_review")!.build({ firstName: first || undefined, reviewUrl: settings.business.review_url || undefined }) },
    { id: "ugc", label: "晒图邀请", body: ORDER_SOP_STEPS.find((s) => s.id === "w_ugc")!.build({ firstName: first || undefined }) },
  ]

  return (
    <Dialog onClose={onClose} width={960}>
      <DialogHead
        title={ev ? `${md(ev.ymd)} ${dowZh(ev.ymd)} ${ev.hm}` : hold ? "日期待定" : "日期未定"}
        tags={
          <>
            <Tag cls={STAGE_TAG_CLASS[stage]}>{stage}</Tag>
            <span title={o.invoice_confirmed_at ? `${o.invoice_confirmed_by === "customer" ? "客户自己点的" : `手动标记（${o.invoice_confirmed_by ?? ""}）`} · ${stamp(o.invoice_confirmed_at)}${confirmState(o) === "stale" ? " · 之后发票又改过，要重发确认链接" : ""}` : "客户还没确认过这版发票"}>
              <Tag cls={CONFIRM_TAG_CLS[confirmState(o)]}>{CONFIRM_LABEL[confirmState(o)]}</Tag>
            </span>
            {openReqs.length > 0 ? <Tag cls="tag-outline">客人改了 {openReqs.length} 项</Tag> : null}
            <span className="mono" style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>
              {o.order_no}
            </span>
            {ev ? <span style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>{inDaysLabel(ev.ymd)}</span> : null}
          </>
        }
        lines={[
          <>
            <strong style={{ color: "var(--color-text)" }}>{displayName(o.customer_name, o.customer_phone)}</strong> · {prettyPhone(o.customer_phone)} · {o.customer_email ?? "—"}
          </>,
          <>
            {o.event_address ?? "地址未填"} · 大人 {o.guest_adult_count ?? 0} / 小孩 {o.guest_child_count ?? 0}
          </>,
          ...(hold
            ? [
                <span key="date-hold" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12 }}>
                  <span style={{ color: "var(--color-accent-700)", fontWeight: 600 }}>
                    日期待定{heldEv ? ` · 原定 ${md(heldEv.ymd)} ${heldEv.hm}` : ""}
                    {lockLabel(o) ? ` · ${lockLabel(o)}` : ""}
                    {hold.note ? ` · ${hold.note}` : ""}
                  </span>
                  <input type="date" className="input" value={holdDate} onChange={(e) => setHoldDate(e.target.value)} style={{ width: 150, minHeight: 30, padding: "2px 8px" }} aria-label="新日期" />
                  <input type="time" className="input" value={holdTime} onChange={(e) => setHoldTime(e.target.value)} style={{ width: 110, minHeight: 30, padding: "2px 8px" }} aria-label="开场时间（可空）" />
                  <button type="button" className="btn btn-primary btn-sm" disabled={!!busy || !holdDate} onClick={() => void setHeldDate()}>
                    {busy === "hold" ? "保存中…" : "定日期"}
                  </button>
                  <span style={{ color: "var(--color-neutral-600)" }}>时间可以先空着</span>
                </span>,
              ]
            : []),
          ...(addrHint
            ? [
                <span key="addr-hint" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12 }}>
                  <span style={{ color: "var(--color-accent-700)", fontWeight: 600 }}>
                    客人{addrHint.via === "map_pin" ? "发了定位" : "短信里给了地址"}：{addrHint.address}
                  </span>
                  <button
                    type="button"
                    className="btn"
                    disabled={addrBusy}
                    onClick={async () => {
                      setAddrBusy(true)
                      try {
                        await adminJson(adminKey, "/api/admin/order-address", { body: { orderId, address: addrHint.address } })
                        setAddrHint(null)
                        await load()
                        setMsg("地址已填进订单")
                      } catch (e) {
                        setMsg(e instanceof Error ? e.message : "填写失败")
                      } finally {
                        setAddrBusy(false)
                      }
                    }}
                  >
                    用这个地址
                  </button>
                </span>,
              ]
            : []),
          <span key="crew" style={{ display: "flex", gap: 12, flexWrap: "wrap", fontSize: 12, alignItems: "center" }}>
            <PlannerPill s={live} project={clarityProject} />
            <span style={{ fontWeight: 600, color: pstate.accent ? "var(--color-accent-700)" : "var(--color-neutral-600)" }}>{pstate.text}</span>
            <span style={{ color: assignments.length || outMark ? "var(--color-neutral-600)" : "var(--color-accent-700)" }}>
              {outMark && !assignments.length ? chefLabel : `师傅 ${chefLabel}`}
              {chefNote ? ` · ${chefNote}` : ""}
            </span>
          </span>,
        ]}
        actions={
          o.customer_phone ? (
            <button type="button" className="btn btn-primary" onClick={() => onCall(o.customer_phone!)}>
              {PhoneIcon} 打电话
            </button>
          ) : null
        }
        onClose={onClose}
      />
      <div style={{ display: "flex", flexWrap: "wrap", padding: "0 20px", borderBottom: "2px solid var(--color-divider)", flexShrink: 0 }}>
        {OTABS.map(([k, label]) => (
          <button key={k} type="button" className="wb-tab" aria-current={curTab === k ? "page" : undefined} onClick={() => goTab(k)} style={{ marginRight: 20 }}>
            {label}
            {k === "planner" && openReqs.length ? <span className="wb-badge">●</span> : null}
          </button>
        ))}
      </div>
      {msg ? <div className="notice" style={{ margin: "12px 20px 0" }}>{msg}</div> : null}
      {/* 客人在派对页上写给我们的话（invoice_data.customerNotes，发票应用存的）：以前只躺在改单请求里，
          订单上看不到——惊喜生日走侧门、到了打电话开大门。没有这个字段就什么都不显示。 */}
      {customerNotes.length ? (
        <div className="notice notice-accent" style={{ margin: "12px 20px 0", padding: "10px 14px", display: "flex", flexDirection: "column", gap: 6 }}>
          <div className="kicker" style={{ color: "var(--color-accent)" }}>客人留言</div>
          {customerNotes.map((n, i) => (
            <div key={i} style={{ fontSize: 13, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
              {n.text}
              {n.at || n.source ? (
                <span style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>
                  {" "}
                  · {[n.at ? stamp(n.at) : "", noteSourceLabel(n.source)].filter(Boolean).join(" · ")}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {curTab === "money" ? (
        <div className="dialog-grid">
          <div className="dialog-col">
            <div>
              <Kicker>核对金额</Kicker>
              <Lines
                rows={[
                  { label: "总报价（发票）", value: money(o.quoted_total_cents), strong: true },
                  ...((o.deposit_paid_total_cents ?? 0) > 0 || !o.stripe_payment_method_id
                    ? [{ label: `已收押金${deposit?.paid_at ? ` · ${stamp(deposit.paid_at)}` : ""}`, value: `− ${money(o.deposit_paid_total_cents)}` }]
                    : [{ label: `${lockLabel(o)}${o.card_on_file_at ? ` · ${stamp(o.card_on_file_at)}` : ""}`, value: "$0 · 派对后扣", muted: true }]),
                  // 12/2 起锁单收 $9.90 押金，付押金的卡同时存下来：48h 内取消再扣的 $190、派对后刷卡都从这张卡扣。
                  ...((o.deposit_paid_total_cents ?? 0) > 0 && savedCardLabel(o)
                    ? [{ label: `${savedCardLabel(o)}${o.card_on_file_at ? ` · ${stamp(o.card_on_file_at)}` : ""}`, value: "取消费 / 尾款可扣", muted: true }]
                    : []),
                  ...(otherPaid > 0 ? [{ label: "其他已收", value: `− ${money(otherPaid)}` }] : []),
                  ...(travel ? [{ label: `含路费（发票）${travel.manual ? " · 手动" : travel.miles != null ? ` · ${Math.round(travel.miles)} 英里` : ""}`, value: `$${travel.fee}`, muted: true }] : []),
                ]}
                total={{ label: "尾款应收", value: money(o.balance_due_cents), color: stage === "待尾款" ? "var(--color-accent-700)" : undefined }}
              />
              {v2Terms ? (
                <div style={{ marginTop: 10 }}>
                  <Kicker>两张账（发票引擎算的）· Zelle/Venmo 那行只在客人问时说</Kicker>
                  {bills ? (
                    <Lines
                      rows={[
                        { label: "现金给师傅（含税）", value: money(bills.cashCents) },
                        { label: "客人问起 Zelle/Venmo 才说：直接给师傅（×1.04）", value: money(Math.round(zelleVenmoPriceOf(bills.cashCents / 100) * 100)) },
                        { label: `刷卡 · 消费税 ${bills.taxRateLabel} ${money(bills.taxCents)} + 手续费 3% ${money(bills.feeCents)}`, value: money(bills.cardCents) },
                      ]}
                    />
                  ) : (
                    <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 4 }}>算账中…（发票接口没回之前，尾款话术只报现金数）</div>
                  )}
                  {bills?.taxEstimated ? <div style={{ fontSize: 12, color: "var(--color-accent-700)", marginTop: 4 }}>税率是估的（默认 9.5%）— 先在发票里按派对地址 Re-rate，再把刷卡数给客人</div> : null}
                </div>
              ) : null}
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button type="button" className="btn btn-secondary btn-left" onClick={openInvoiceTool}>
                发 / 改 Invoice（专业表单）
              </button>
              <button type="button" className="btn btn-secondary btn-left" disabled={busy === "viewinv"} onClick={() => void viewInvoice()}>
                {busy === "viewinv" ? "打开中…" : "看当前 Invoice"}
              </button>
              <button type="button" className="btn btn-secondary btn-left" disabled={!lead} onClick={() => lead && onOpenLead(lead.id)} title={lead ? "打开线索期的对话和承诺" : "没找到对应线索"}>
                线索期承诺 / 优惠
              </button>
              <button type="button" className="btn btn-secondary btn-left" disabled={busy === "cooler"} onClick={() => void openCoolerSheet()} title="给后勤打印：这一单要放进保温箱的东西，大字中文，没有客户信息和价格">
                {busy === "cooler" ? "打开中…" : "备料单（打印）"}
              </button>
              {logiStaff.length > 0 || logiOwner ? (
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, whiteSpace: "nowrap" }} title="这一单哪位后勤备货：备料单上印这个名字，人头工钱也算给他">
                  备货负责人
                  <select className="input" style={{ width: "auto", minWidth: 110, padding: "6px 8px" }} value={logiOwner?.staffId ?? ""} disabled={viewerRole !== "owner" || logiOwner === undefined || !!logiOwner?.settled || busy === "logi"} onChange={(e) => void saveLogiOwner(e.target.value)}>
                    <option value="">未定</option>
                    {chefs
                      .filter((c) => c.role === "logistics" && (c.status === "active" || c.id === logiOwner?.staffId))
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </select>
                  {logiOwner?.settled ? <span style={{ color: "var(--color-neutral-600)" }}>已结</span> : null}
                </label>
              ) : null}
            </div>
            <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: -10 }}>人数、菜单、路费、报价一律在专业表单里算和改，保存后这里自动同步。</div>
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
              <span style={{ whiteSpace: "nowrap" }}>备货备注</span>
              <input
                className="input"
                style={{ flex: 1, padding: "6px 8px" }}
                value={prepNote}
                maxLength={300}
                disabled={viewerRole !== "owner" || logiOwner === undefined}
                placeholder="写给师傅和后勤的话：印在后勤备货单和师傅的备料单链接上（客人看不到）；不写就不印"
                title="2026-11-12 起，这里写的会印在师傅备料单链接的「派对前必看 → 办公室备注」里，也印在后勤备货单上。客人看不到。改了它，72 小时内的派对系统约 10 分钟后会短信告诉师傅改了什么（还是原来那条链接）。"
                onChange={(e) => setPrepNote(e.target.value)}
                onBlur={() => void savePrepNote()}
                onKeyDown={(e) => {
                  if (isPlainEnter(e)) (e.target as HTMLInputElement).blur()
                }}
              />
              {prepNote.trim() !== prepNoteSaved.trim() ? <span style={{ color: "var(--color-neutral-600)", whiteSpace: "nowrap" }}>没保存</span> : prepNoteSaved ? <span style={{ color: "var(--color-neutral-600)", whiteSpace: "nowrap" }}>已保存</span> : null}
            </label>
            {/* 订单另加（自定义项，老板 2026-11-21）：菜单上没有的东西（白米饭是第一个），账单、备料单、备货清单各一行。 */}
            <CustomItemsPanel
              adminKey={adminKey}
              orderId={o.id}
              invoiceData={o.invoice_data}
              canEdit={viewerRole === "owner"}
              onSaved={async () => {
                await load()
                await onChanged()
              }}
            />
          </div>
          <div className="dialog-col dialog-side" style={{ gap: 14 }}>
            <div>
              <Kicker>难度小结</Kicker>
              <div role="group" aria-label="难度 1 到 5" style={{ display: "flex", gap: 4, marginTop: 6 }}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    className="wb-chip"
                    aria-pressed={diff.score === n ? "true" : "false"}
                    style={diff.score === n && n >= 4 ? { background: "var(--color-accent)", borderColor: "var(--color-accent)", color: "#fff" } : undefined}
                    title={n === 1 ? "最省心" : n === 5 ? "最费心" : undefined}
                    onClick={() => void saveDifficulty(diff.score === n ? null : n, diff.note)}
                  >
                    {n}
                  </button>
                ))}
              </div>
              <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 4 }}>1 最省心 · 5 最费心；3 分以上派熟手</div>
              <textarea
                className="input"
                rows={7}
                maxLength={800}
                style={{ marginTop: 8, fontSize: 13, lineHeight: 1.55, resize: "vertical" }}
                placeholder="这位客人哪里要小心：挑剔/比价/砍价、过敏或病、表演期望、地址没给、桌椅场地……"
                value={diff.note}
                onChange={(e) => setDiff((d) => ({ ...d, note: e.target.value }))}
                onBlur={() => {
                  if (diff.note.trim() !== diffNoteSaved.trim()) void saveDifficulty(diff.score, diff.note)
                }}
              />
              <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>
                {diff.note.trim() !== diffNoteSaved.trim() ? "没保存（点别处就存）" : diff.at ? `${diff.by ?? "—"} · ${stamp(diff.at)}` : "只给自己看，客人和师傅都看不到"}
              </div>
            </div>
            <div className="hr" style={{ margin: "4px 0" }} />
            <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>
              尾款怎么收的（师傅代收现金 / 刷卡 / 已付清）去 <strong>厨师 → 结算</strong> 或本单 <strong>Planner · 派单</strong> 里确认——确认那一下会自动把订单登记成已收，师傅那份也同时进结算，不用在这里再录一遍。
            </div>
            <div style={{ fontSize: 12, color: "var(--color-neutral-600)", borderTop: "1px solid var(--color-line)", paddingTop: 10 }}>
              <div className="kicker" style={{ marginBottom: 4 }}>已收</div>
              {(detail?.payments ?? []).length === 0 ? <div>还没有收款记录</div> : null}
              {(detail?.payments ?? []).map((p) => (
                <div key={p.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "3px 0" }}>
                  <span>
                    {p.type === "deposit" ? "押金" : p.type === "final" ? "尾款" : p.type ?? "收款"} · {p.provider ?? "—"}
                    {p.status && p.status !== "paid" ? ` · ${p.status}` : ""}
                  </span>
                  <span style={{ whiteSpace: "nowrap" }}>
                    {money(p.amount_cents)} · {stamp(p.paid_at ?? p.created_at)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {curTab === "planner" ? (
        <div className="dialog-col">
          {mergedReq.count > 0 ? (
            <div className="notice notice-accent" style={{ display: "flex", flexDirection: "column", gap: 8, padding: "12px 14px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                <h6 style={{ margin: 0, color: "var(--color-accent)" }}>
                  客人在 Planner 改了 · {stamp(mergedReq.latestAt)}
                  {mergedReq.count > 1 ? <span style={{ fontWeight: 400 }}> · {mergedReq.count} 次改动合并</span> : null}
                </h6>
                <span style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>{mergedReq.anyUnreviewed ? "未核对" : "已核对，待通知师傅"}</span>
              </div>
              <div style={{ fontSize: 13 }}>
                {mergedReq.changes.length === 0 ? (
                  <div style={{ color: "var(--color-neutral-600)", padding: "5px 0" }}>改来改去又改回去了，实际没有变化</div>
                ) : null}
                {mergedReq.changes.map((c, i) => (
                  <div key={i} style={{ display: "grid", gridTemplateColumns: "88px 1fr", gap: 8, padding: "5px 0", borderBottom: "1px solid var(--color-line)" }}>
                    <span style={{ color: "var(--color-neutral-600)" }}>{c.field}</span>
                    <span>
                      {c.from ? (
                        <>
                          <span style={{ textDecoration: "line-through", color: "var(--color-neutral-500)" }}>{c.from}</span> →{" "}
                        </>
                      ) : null}
                      <strong>{c.to}</strong>
                    </span>
                  </div>
                ))}
                {mergedReq.messages.map((m) => (
                  <div key={m.id} style={{ marginTop: 6, whiteSpace: "pre-wrap" }}>
                    客人留言{mergedReq.messages.length > 1 ? `（${stamp(m.at)}）` : ""}：{m.text}
                  </div>
                ))}
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {mergedReq.anyUnreviewed ? (
                  <button type="button" className="btn btn-primary btn-left" disabled={!!busy} onClick={() => void requestAction(mergedReq.all, "confirm")}>
                    已核对
                  </button>
                ) : null}
                <button type="button" className="btn btn-secondary btn-left" disabled={!!busy} onClick={() => void requestAction(mergedReq.all, "complete")}>
                  已更新 · 通知师傅
                </button>
                <button type="button" className="btn btn-secondary btn-left" onClick={() => toSms(`${settings.business.brand}: got your update for the ${ev ? `${md(ev.ymd)} ` : ""}party - I've updated the invoice, you'll get the new copy by email. Anything else, just text here.`)}>
                  发短信确认新金额
                </button>
              </div>
            </div>
          ) : null}
          <div>
            <Kicker>Planner 当前</Kicker>
            <div style={{ fontSize: 13, display: "grid", gridTemplateColumns: "72px 1fr", gap: 8, borderTop: "2px solid var(--color-divider)", paddingTop: 8 }}>
              <span style={{ color: "var(--color-neutral-600)" }}>人数</span>
              <span>
                大人 {o.guest_adult_count ?? 0} · 小孩 {o.guest_child_count ?? 0}
              </span>
              <span style={{ color: "var(--color-neutral-600)" }}>状态</span>
              <span style={{ color: pstate.accent ? "var(--color-accent-700)" : undefined }}>{pstate.text}</span>
              <span style={{ color: "var(--color-neutral-600)" }}>最后改动</span>
              <span>{pstate.at || "—"}</span>
              {live && live.state !== "earlier" ? (
                <>
                  <span style={{ color: "var(--color-neutral-600)" }}>此刻</span>
                  <span>
                    <PlannerPill s={live} project={clarityProject} />
                    <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>
                      {live.events} 步：{live.steps.slice(0, 5).reverse().map(stepLabel).join(" → ")}
                      {live.guests != null ? ` · ${live.guests} 人${live.picked != null ? `，选菜 ${live.picked}/${live.guests}` : ""}` : ""}
                    </div>
                  </span>
                </>
              ) : null}
            </div>
          </div>
          <div>
            <Kicker>派单</Kicker>
            <div style={{ fontSize: 13, borderTop: "2px solid var(--color-divider)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span>
                  <strong style={{ color: assignments.length || outMark ? undefined : "var(--color-accent-700)" }}>{chefLabel}</strong>
                  {chefNote ? <span style={{ color: "var(--color-neutral-600)" }}> · {chefNote}</span> : null}
                </span>
                {assignments.length ? (
                  <span style={{ display: "flex", gap: 4 }}>
                    {assignments.map((a) => (
                      <button key={a.assignmentId} type="button" className="btn btn-ghost btn-sm" onClick={() => onOpenChef(a.staffId)}>
                        {a.name} →
                      </button>
                    ))}
                  </span>
                ) : null}
              </div>
              {/* 外包（老板 2026-11-18）：合作公司做，不派师傅、不发备料单；合作方要的是 invoice。标外包、改回直营在当天的派单地图上。 */}
              {outMark ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <Tag cls="tag-neutral">外包</Tag>
                    <span style={{ color: "var(--color-neutral-600)" }}>
                      {[outMark.at ? `${stamp(outMark.at)} 标的` : "", outMark.note ?? ""].filter(Boolean).join(" · ")}
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={!partnerLink}
                      title={partnerLink ?? "还没有链接：在派单地图上改回直营再标一次外包会生成"}
                      onClick={() => {
                        if (!partnerLink) return
                        copyText(partnerLink)
                        setMsg(`已复制给合作方的 invoice 链接（打开就是订单现在的样子，派对后两周内都能打开）：${partnerLink}`)
                      }}
                    >
                      复制给合作方的 invoice 链接
                    </button>
                  </div>
                  <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>合作公司做：不派师傅、不发备料单、不进备货清单。客人那边看不到外包。要自己做，去当天的派单地图点「改回直营」。</div>
                  {assignments.length ? <div style={{ fontSize: 12, color: "var(--color-accent-700)" }}>标了外包，名单上却还有 {chefLabel}：在下面把人拿掉保存；要自己做，去当天的派单地图改回直营。</div> : null}
                </div>
              ) : null}
              {outMark && !assignments.length ? null : (
              <>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {chefs
                  .filter((c) => (c.status === "active" && c.role !== "logistics") || (team ?? []).includes(c.id))
                  .map((c) => {
                    const on = (team ?? []).includes(c.id)
                    const dayLoad = ev ? c.shifts.filter((s) => s.date === ev.ymd && s.orderId !== o.id).length : 0
                    return (
                      <Chip key={c.id} small active={on} onClick={() => setTeam((t) => (t ?? []).includes(c.id) ? (t ?? []).filter((x) => x !== c.id) : [...(t ?? []), c.id])} title={`${c.areas.join("/")} · ${c.skills.join("、")}`}>
                        {c.name}
                        {dayLoad ? <span style={{ opacity: 0.7 }}> · 当天已有 {dayLoad} 场</span> : null}
                      </Chip>
                    )
                  })}
                {chefs.length === 0 ? <span style={{ color: "var(--color-neutral-600)" }}>还没有厨师，去"员工"页添加。</span> : null}
              </div>
              {teamDirty ? (
                <div style={{ display: "flex", gap: 6 }}>
                  <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => void saveTeam()}>
                    {busy === "assign" ? "保存中…" : `保存派单（${(team ?? []).length} 位）`}
                  </button>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTeam(assignments.map((a) => a.staffId))}>
                    还原
                  </button>
                </div>
              ) : null}
              {/* 换人会通知到人（2026-11-11）：保存之前先说清楚谁会收到短信，免得点错了才发现。 */}
              {teamDirty && removedFromTeam.length ? (
                <div style={{ fontSize: 12, color: "var(--color-accent-700)" }}>
                  保存后 {removedFromTeam.join("、")} 不再是这场的师傅：收到过备料单的会自动收到短信「…那场改给别人了，你不用去，之前的备料单作废」，备料单链接同时作废。
                </div>
              ) : null}
              {teamDirty && addedToTeam.length ? (
                <div style={{ fontSize: 12, color: "var(--color-accent-700)" }}>
                  保存后 {addedToTeam.join("、")} 派到这场：这单的备料单已经发出去过的话，会当场自动把备料单短信发给他。
                </div>
              ) : null}
              {/* 派工计划：几位师傅几台灶、站位、答应过客人什么，和派了几个人对不对得上。 */}
              <DispatchPlanPanel adminKey={adminKey} order={o} staffing={detail?.staffing} cooksFallback={assignments.length} viewerRole={viewerRole} onSaved={async () => { await Promise.all([load(), onChanged()]) }} />
              <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>多位师傅同场时人头平均分，每位按自己那份算工钱；改人数后自动重分。备料单按发票里存的份量生成，改了发票要再发一次。</div>
              </>
              )}
            </div>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button type="button" className="btn btn-secondary btn-left" onClick={openInvoiceTool}>
              改日期 / 人数 / 菜单（专业表单）
            </button>
            {ev && o.order_status !== "cancelled" ? (
              <button type="button" className="btn btn-secondary btn-left" disabled={!!busy} onClick={() => void putOnHold()} title="付了押金、日期还没定：从日历上拿掉，订单和押金留着">
                {busy === "hold" ? "处理中…" : "日期待定（hold）"}
              </button>
            ) : null}
            {viewerRole === "owner" && o.order_status !== "cancelled" ? (
              <button type="button" className="btn btn-secondary btn-left" disabled={!!busy} onClick={() => void cancelThisOrder()} title="客人不办了：订单标取消，派的师傅自动收到短信，线索标流失。会先问原因、再让你确认。">
                {busy === "cancel" ? "处理中…" : "取消订单"}
              </button>
            ) : null}
            <button type="button" className="btn btn-secondary btn-left" disabled={!!busy} onClick={() => void call("planner", async () => toSms(`Here's your party planner - set up the tables and share it with your guests so everyone picks their own proteins: ${await plannerLink()}`))}>
              {busy === "planner" ? "生成中…" : "给客人发 Planner 链接"}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-left"
              onClick={() =>
                toSms(
                  `${settings.business.brand}: quick 30-second check for your ${ev ? `${md(ev.ymd)} ` : ""}party - date, address, guest count and menu all on one page. Tap confirm if it's exactly right: https://www.realhibachi.com/confirm?o=${o.id}`,
                )
              }
            >
              {confirmState(o) === "stale" ? "重发确认链接（发票改过）" : "发确认链接"}
            </button>
            {confirmState(o) !== "confirmed" && viewerRole === "owner" ? (
              <button
                type="button"
                className="btn btn-secondary btn-left"
                disabled={!!busy}
                onClick={() =>
                  void call("mark_confirm", async () => {
                    if (!(await askConfirm({ title: "标记客户已确认", message: "客户在短信/电话里说这版没问题？记下经手时间，发票再改会自动打回未确认。", okLabel: "标记" }))) return
                    const d = await adminJson<{ ok: boolean; error?: string }>(adminKey, "/api/admin/orders/confirm-invoice", { body: { orderId: o.id } })
                    if (!d.ok) throw new Error(d.error ?? "失败")
                    await Promise.all([load(), onChanged()])
                  })
                }
              >
                {busy === "mark_confirm" ? "标记中…" : "标记客户已确认"}
              </button>
            ) : null}
            {/* 派单存下来之后才发得了备料单——没定人就没人可发。 */}
            {!teamDirty
              ? assignments.map((a) => (
                  <button key={a.assignmentId} type="button" className="btn btn-secondary btn-left" disabled={!!busy} onClick={() => void sendSheet(a.staffId, a.name)}>
                    {busy === `sheet:${a.staffId}` ? "发送中…" : `发备料单给 ${a.name}`}
                  </button>
                ))
              : null}
          </div>
          <div>
            <Kicker>桌面 Setup</Kicker>
            <SetupPanel order={o} />
          </div>
          {sheet ? (
            <div className="notice" style={{ fontSize: 12.5, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ flex: 1, minWidth: 0 }}>{sheet.text}</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => copyText(sheet.url)}>
                复制链接
              </button>
            </div>
          ) : null}
        </div>
      ) : null}


      {curTab === "sms" ? (
        <div className="dialog-col" style={{ paddingTop: 0 }}>
          <div>
            <Kicker>邮件 · {settings.business.support_email}</Kicker>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {EMAIL_TEMPLATES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className="wb-chip wb-chip-sm"
                  aria-pressed={emailTpl === t.id ? "true" : "false"}
                  disabled={!o.customer_email}
                  onClick={() => {
                    setEmailTpl(t.id)
                    setEmailDraft(buildEmail(o, t.id, settings, bills))
                  }}
                >
                  {t.label}
                </button>
              ))}
              {!o.customer_email ? <span style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>没有邮箱</span> : null}
            </div>
            {emailTpl ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
                <input className="input" value={emailDraft.subject} onChange={(e) => setEmailDraft({ ...emailDraft, subject: e.target.value })} />
                <textarea className="input" rows={8} value={emailDraft.body} onChange={(e) => setEmailDraft({ ...emailDraft, body: e.target.value })} />
                <div style={{ display: "flex", gap: 6 }}>
                  <button type="button" className="btn btn-primary" disabled={!!busy} onClick={() => void sendEmail()}>
                    {busy === "email" ? "发送中…" : `发给 ${o.customer_email}`}
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => setEmailTpl(null)}>
                    取消
                  </button>
                </div>
              </div>
            ) : null}
          </div>
          <SmsThreadPanel
            adminKey={adminKey}
            phone={o.customer_phone}
            leadId={lead?.id ?? null}
            peerLabel={first || "客户"}
            insert={insert}
            quickReplies={smsChips}
            header={
              <div className="kicker" style={{ padding: "10px 0", borderBottom: "1px solid var(--color-line)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <span>短信 · {settings.business.support_phone}{lead ? " · 记进线索时间线" : ""}</span>
                {/* 成单的客人照样会发短信，手机照样会提醒，所以同一颗开关也得在
                    这里（老板 2026-09-27）。没有线索行就没有水位线可写。 */}
                {lead ? (
                  <button type="button" className="wb-chip wb-chip-sm" disabled={!!busy} title="到此为止：手机和巡检都不再提醒这条。客人再发新消息照样响。" onClick={() => void ackReplies()}>
                    {busy === "ack" ? "…" : "不用回"}
                  </button>
                ) : null}
              </div>
            }
          />
        </div>
      ) : null}

      {curTab === "records" ? (
        <div className="dialog-col">
          <div>
            <Kicker>派对照片（师傅端上传）</Kicker>
            <OrderPhotosPanel adminKey={adminKey} orderId={o.id} />
          </div>
          <div>
            <Kicker>派对相册（客人传照片视频，传了的人各拿 $50 券）</Kicker>
            <PartyAlbumPanel adminKey={adminKey} orderId={o.id} customerName={o.customer_name ?? null} />
          </div>
          <div>
            <Kicker>已发送的发票（存档）</Kicker>
            <InvoiceArchivePanel adminKey={adminKey} orderNo={o.order_no} orderId={o.id} />
          </div>
          <div>
            <Kicker>时间线（{detail?.events.length ?? "…"}）</Kicker>
            <div style={{ fontSize: 12.5, borderTop: "2px solid var(--color-divider)" }}>
              {(detail?.events ?? []).map((e) => (
                <div key={e.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "5px 0", borderBottom: "1px solid var(--color-line)" }}>
                  <span>
                    <strong>{ORDER_EVENT_LABELS[e.action] ?? e.action}</strong>
                    {e.metadata && typeof e.metadata.title === "string" ? <span style={{ color: "var(--color-neutral-600)" }}> · {e.metadata.title}</span> : null}
                    {e.action === "chef_assigned" && Array.isArray(e.metadata?.names) ? <span style={{ color: "var(--color-neutral-600)" }}> · {(e.metadata!.names as string[]).join(" + ") || "清空"}</span> : null}
                    {e.action === "outsourced_set" && Array.isArray(e.metadata?.names) && (e.metadata!.names as string[]).length ? <span style={{ color: "var(--color-neutral-600)" }}> · 撤下 {(e.metadata!.names as string[]).join(" + ")}</span> : null}
                    {e.action === "chef_removed_notified" && typeof e.metadata?.staff_name === "string" ? (
                      <span style={{ color: "var(--color-neutral-600)" }}>
                        {" "}
                        · {e.metadata.staff_name}
                        {(e.metadata.sms as { error?: string } | undefined)?.error ? "（短信没发出去）" : ""}
                      </span>
                    ) : null}
                    {e.action.startsWith("order_cancelled") && typeof e.metadata?.reason === "string" ? <span style={{ color: "var(--color-neutral-600)" }}> · {e.metadata.reason}</span> : null}
                    <span style={{ color: "var(--color-neutral-500)" }}> · {e.actor}</span>
                  </span>
                  <span style={{ color: "var(--color-neutral-600)", whiteSpace: "nowrap" }}>{stamp(e.created_at)}</span>
                </div>
              ))}
            </div>
          </div>
          {/* 两种备注分开摆（老板 2026-09-24 定）：orders.notes 会原样印在客户发票的
              NOTES 框里，internal_notes 不会。以前三种混在一个"备注"标题下，看不出
              哪一条客户会看到，于是"7 PM 是他 9/22 短信里定的、地址待定"这种过程记录
              跟着发票发了出去。 */}
          {o.notes || o.customer_notes ? (
            <div>
              <Kicker>备注 · 客户在发票上看得到</Kicker>
              <div style={{ fontSize: 13, whiteSpace: "pre-wrap" }}>{[o.customer_notes, o.notes].filter(Boolean).join("\n\n")}</div>
            </div>
          ) : null}
          {o.internal_notes ? (
            <div>
              <Kicker>内部备注 · 客户看不到</Kicker>
              <div style={{ fontSize: 13, whiteSpace: "pre-wrap", color: "var(--color-neutral-700)" }}>{o.internal_notes}</div>
            </div>
          ) : null}
          {viewerRole === "owner" ? (
            <div style={{ fontSize: 11, color: "var(--color-neutral-500)" }}>
              订单 ID <span className="mono">{o.id}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  )
}

// 客户在 /rentals 自己选的桌面主题（2026-09-23 上线）。选了就显示选了什么、
// 装哪箱盘子；没选就给一条能直接发给他的链接——链接带 lead_id，他点开选完
// 直接写回这张订单，不用我们手抄。
function SetupPanel({ order }: { order: OrderRow }) {
  const [copied, setCopied] = useState(false)
  const sel = order.setup_selection ?? null
  const leadId = typeof order.source_metadata?.lead_id === "string" ? order.source_metadata.lead_id : ""
  const link = leadId ? `https://www.realhibachi.com/rentals?lead_id=${leadId}` : ""
  const theme = sel?.pkg === "full" ? findTheme(sel.themeId) : undefined
  const variant = findVariant(theme, sel?.variantId)
  const copy = () => {
    copyText(link)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2000)
  }

  if (!sel) {
    return (
      <div style={{ fontSize: 13, display: "flex", flexDirection: "column", gap: 8, borderTop: "2px solid var(--color-divider)", paddingTop: 8 }}>
        <span style={{ color: "var(--color-neutral-600)" }}>客户还没选桌面主题。</span>
        {link ? (
          <button type="button" className="btn btn-secondary btn-left" onClick={copy}>
            {copied ? "已复制" : "复制“选主题”链接发给客户"}
          </button>
        ) : (
          <span style={{ color: "var(--color-neutral-500)", fontSize: 12 }}>这张单没挂 lead_id，发不了链接，只能口头问。</span>
        )}
      </div>
    )
  }

  const sw = variant?.swatch
  return (
    <div style={{ fontSize: 13, display: "flex", gap: 12, alignItems: "flex-start", borderTop: "2px solid var(--color-divider)", paddingTop: 8 }}>
      <span style={{ width: 56, height: 56, flex: "none", borderRadius: 10, overflow: "hidden", background: "var(--color-surface)", display: "grid", placeItems: "center" }}>
        {variant?.photo ? (
          // eslint-disable-next-line @next/next/no-img-element -- 后台 56px 缩略图
          <img src={variant.photo.src} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        ) : sw ? (
          <span style={{ width: "78%", aspectRatio: "1", borderRadius: "50%", background: sw.charger, display: "grid", placeItems: "center", boxShadow: "inset 0 0 0 1px rgba(0,0,0,.12)" }}>
            <span style={{ width: "74%", aspectRatio: "1", borderRadius: "50%", background: sw.plate, display: "grid", placeItems: "center" }}>
              <span style={{ width: "28%", aspectRatio: "1", borderRadius: "50%", background: sw.accent }} />
            </span>
          </span>
        ) : null}
      </span>
      <span style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
        <strong>{describeSetup(sel)}</strong>
        {variant ? <span style={{ color: "var(--color-neutral-600)" }}>装车：{variant.packLabel}</span> : null}
        {sel.chosenAt ? <span style={{ color: "var(--color-neutral-500)", fontSize: 12 }}>客户自己选的 · {stamp(sel.chosenAt)}</span> : null}
        {link ? (
          <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: "flex-start", paddingLeft: 0 }} onClick={copy}>
            {copied ? "已复制" : "复制链接（客户可以改）"}
          </button>
        ) : null}
      </span>
    </div>
  )
}
