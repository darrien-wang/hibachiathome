// Shapes the chef routes return (app/api/admin/chefs, chef-media).
import type { ChefRate, DocState } from "@/lib/chef-pay"

export type ShiftRow = {
  assignmentId: string
  orderId: string
  orderNo: string | null
  date: string
  eventStart: string | null
  customer: string | null
  address: string | null
  guests: number
  share: number
  /** 折算人数（小孩 0.5）和这位师傅分到的折算人数——页面显示用。 */
  heads?: number
  shareHeads?: number
  /** 派工上记了和平分不一样的人头（老板 2026-12-15 Steven / Sisi 26 / 15）：这一位占几成、"Steven 26 / Sisi 15"。平分时没有。 */
  shareFrac?: number
  split?: string | null
  team: Array<{ id: string; name: string; fixed?: boolean }>
  payCents: number
  /** 结算页定的这场一口价（2026-11-13）；null = 按人头算。 */
  payFixedCents?: number | null
  /** 桌椅 $4/人、路费(超50mi×$1)——结算明细的另外两条腿（好评是 chef 级逐条记录）。 */
  tablesCents: number
  travelCents: number
  /** 食材加工费：后勤备的料，每个成人 $1（老板 2026-10-13），2026-12-05 起的派对收费小孩再扣 $0.50，从师傅这场扣。 */
  prepFeeCents: number
  counts: { adults: number; kids: number; littles: number }
  /** 谈价时定在线索上的特殊人头规则（发票按大人备料、工钱按小孩算），counts 已经按它算过。 */
  chefRule?: { adultsAsKids: number | "all"; note?: string; label: string } | null
  tableHeads: number
  /** 单租的椅子、桌子（按件给，D-1106-03）；tablesCents 里已经含着。 */
  setupPieces?: { chairs: number; tables: number }
  hasTables: boolean
  miles: number | null
  /** 里程哪来的：google / osrm（按地址实量）、*_city_fallback（按城市估）、invoice（发票上的数）。 */
  milesSource?: string | null
  cashCents: number
  cashSource: "manual" | "chef_sheet" | "none"
  settledAt: string | null
  status: string
  orderStatus: string | null
  balanceDueCents: number | null
  /** 派对办完了没（开席 + 时长 + 收拾）。没办完就不知道尾款怎么收，别算进结算。 */
  partyOver: boolean
  method: SettleMethod | null
  cardGrossCents: number
  cardFeeCents: number
  /** Stripe 净额 − 应收尾款：客人刷卡时给师傅的小费，钱在我们手上。 */
  cardTipCents: number
  /** 客人当场塞给师傅的现金，师傅自己留着，不进净额。 */
  cashTipCents: number
  settlementRef: string | null
  settlementNote: string | null
  /** 工钱结过了没（可以提前于派对结）。settledAt 才代表这场彻底清了。 */
  paySettledAt: string | null
  paySettledCents: number
}

export type SettleMethod = "cash" | "card" | "prepaid" | "other"
export const METHOD_LABELS: Record<SettleMethod, string> = { cash: "师傅代收现金", card: "客人刷卡", prepaid: "已付清 / 转账", other: "其它" }
export const METHOD_SHORT: Record<SettleMethod, string> = { cash: "现金代收", card: "刷卡", prepaid: "已付清", other: "其它" }

/** 这场还欠师傅多少：人头费（结过不算）+ 桌椅 + 路费 + 卡上小费 − 代收现金 − 食材加工费。 */
export function shiftNet(s: ShiftRow): number {
  return (s.paySettledAt ? 0 : s.payCents) + s.tablesCents + s.travelCents + s.cardTipCents - s.cashCents - (s.prepFeeCents ?? 0)
}

import type { StaffRole } from "@/lib/staff-roles"
export { ROLE_LABELS, STAFF_ROLES, roleOf, type StaffRole } from "@/lib/staff-roles"
/** 后勤的一单：人头 = 大人 + 收费小孩 × 0.5（免费小孩不计）。 */
export type LogisticsRow = { orderId: string; orderNo: string | null; date: string; customer: string | null; adults: number; kids: number; littles: number; heads: number; cents: number }
/** open = 勾了且办了（可结）；upcoming = 勾了还没办；candidates = 没勾的单。 */
export type LogisticsLedger = { perHeadCents: number; startDate: string; open: LogisticsRow[]; upcoming: LogisticsRow[]; candidates: LogisticsRow[] }

/** 当帮手跟的一台。done = 派对办了。 */
export type HelpRow = { orderId: string; orderNo: string | null; date: string; time: string; customer: string | null; guests: number; leads: string[]; done: boolean }
/** 学徒出师前：先看 4 台，再半独立做 10 台（厨师手册 2026-12-15 翻倍）。 */
export const APPRENTICE_WATCH = 4
export const APPRENTICE_ASSIST = 10

export type ChefSummary = {
  id: string
  name: string
  phone: string | null
  status: string
  role: StaffRole
  /** 只有后勤有：勾给她、办了、还没结的单。 */
  logi: { openCents: number; openParties: number; openHeads: number } | null
  /** 当帮手（学徒跟台）：已经跟完的台数、接下来要跟的台数。 */
  helpDone?: number
  helpUpcoming?: number
  rate: ChefRate | null
  skills: string[]
  areas: string[]
  billing_cycle: string
  last_settled_at: string | null
  shifts: ShiftRow[]
  good: number
  bad: number
  late: number
  perfCount: number
  openShifts: number
  /** 办完了但还没说尾款怎么收的场次数——这些一分钱都还算不出来。 */
  awaitingMethod: number
  openPayCents: number
  openCashCents: number
  openTipCents: number
  pendingReceipts: number
  pendingReceiptCents: number
  doc: DocState
  taxMissing: boolean
}

export type OrderAssignment = { assignmentId: string; staffId: string; name: string; share: number | null }
export type AssignmentMap = Record<string, OrderAssignment[]>

export type ChefRecord = {
  id: string
  full_name: string | null
  display_name: string | null
  staff_type: string | null
  role?: StaffRole | null
  pay_start_date?: string | null
  status: string
  email: string | null
  phone: string | null
  notes: string | null
  is_bookable: boolean | null
  wechat: string | null
  base_pay_cents: number
  head_from: number
  per_head_cents: number
  skills: string[]
  areas: string[]
  billing_cycle: string
  last_settled_at: string | null
  food_handler_no: string | null
  food_handler_exp: string | null
  id_type: string | null
  id_last4: string | null
  id_exp: string | null
  tax_form: string | null
  tax_legal_name: string | null
  tax_id_last4: string | null
  tax_address: string | null
}

export type PerfRow = { id: string; order_id: string | null; event_date: string; customer_label: string | null; review: "good" | "bad" | null; comment: string | null; late_minutes: number; source: string; created_at: string }
export type ChefFile = { id: string; order_id: string | null; kind: "receipt" | "photo" | "video" | "food_card" | "id_doc" | "w9" | "other"; title: string | null; content_type: string | null; bytes: number | null; amount_cents: number | null; status: "none" | "pending" | "approved" | "paid" | "rejected"; approved_at: string | null; settled_at: string | null; note: string | null; uploaded_by: string | null; created_at: string }
export type Settlement = { id: string; period_start: string | null; period_end: string | null; shifts: number; pay_cents: number; reimb_cents: number; cash_cents: number; tip_cents?: number | null; tables_cents?: number | null; travel_cents?: number | null; review_cents?: number | null; token?: string | null; net_cents: number; method: string | null; note: string | null; created_by: string | null; created_at: string; status?: "draft" | "settled" | "void"; settled_at?: string | null }
/** 公司发出去的东西（工服 / 刀具 / 装备）。returned_on 为空 = 还在他手上。 */
export type AssetRow = { id: string; item_key: string; label: string; qty: number; size: string | null; issued_on: string; returned_on: string | null; condition: string | null; unit_cost_cents: number | null; note: string | null; created_by: string | null }
/** 客人在 Google/Yelp 留的好评（搜师傅名字搜到的），一条一档：无图 $2、带图 $3。 */
export type ReviewBonus = { id: string; platform: "google" | "yelp" | "other"; review_date: string; reviewer: string | null; has_photo: boolean; excerpt: string | null; url: string | null; review_id?: string | null; cents: number; settlement_id: string | null; settled_at: string | null; created_at: string }
export type ChefDetail = { chef: ChefRecord; shifts: ShiftRow[]; performance: PerfRow[]; files: ChefFile[]; settlements: Settlement[]; draft?: Settlement | null; assets?: AssetRow[]; reviews?: ReviewBonus[]; logistics?: LogisticsLedger; helping?: HelpRow[]; today: string; sensitive?: boolean }

export type MediaItem = {
  id: string
  source: "order_photos" | "chef_files"
  date: string
  chef: string
  event: string
  orderId: string | null
  type: "photo" | "video"
  contentType: string | null
  url: string | null
  storagePath: string
  phase: string | null
  createdAt: string
}

export const FILE_KIND_LABELS: Record<ChefFile["kind"], string> = { receipt: "发票", photo: "照片", video: "视频", food_card: "Food Handler", id_doc: "证件", w9: "W-9", other: "其他" }
export const FILE_STATUS_LABELS: Record<ChefFile["status"], string> = { none: "", pending: "待报销", approved: "已批准，待结算", paid: "已报销", rejected: "已拒" }

/**
 * Monday that starts the week containing ymd. Chef weeks run Mon–Sun
 * (2026-09-28 用户定：周日是结算周期的最后一天)——周六晚结账，周日那台用
 * "提前结算"按代收现金并进来一起结。
 */
export function weekStartOf(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d.toISOString().slice(0, 10)
}
