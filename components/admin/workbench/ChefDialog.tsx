"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { adminJson, AdminApiError } from "./api"
import { Chip, Dialog, DialogHead, Field, Kicker, PhoneIcon, Tag } from "./ui"
import { askConfirm, askPrompt } from "./ask"
import { addDays, copyText, dowZh, md, money, prettyPhone, ptToday, stamp } from "./helpers"
import { headsText } from "@/lib/party-heads"
import { APPRENTICE_ASSIST, APPRENTICE_WATCH, FILE_KIND_LABELS, FILE_STATUS_LABELS, METHOD_LABELS, METHOD_SHORT, shiftNet, weekStartOf, type AssetRow, type ChefDetail, type ChefFile, type SettleMethod, type ShiftRow } from "./chef-types"
import type { ChefTabKey } from "./ChefsTab"
import { LogisticsSettle } from "./LogisticsSettle"
import { SmsThreadPanel } from "@/components/admin/sms-thread-panel"
import { BILLING_LABELS, CHAIR_ONLY_CENTS, chefPayCents, docState, rateLabel, TABLE_CHAIR_PER_HEAD_CENTS, TABLE_ONLY_CENTS, taxMissing } from "@/lib/chef-pay"
import { assetRank } from "@/lib/staff-assets"
import type { WorkbenchSettings } from "@/lib/workbench-settings-shared"

// 员工弹窗（厨师；后勤只有 资料 / 证件 / 结算 / 文件，结算页是 LogisticsSettle）· 场次 / 资料·工价 / 评价·准时 / 证件·报税 / 结算 / 文件.
// Reads /api/admin/chefs?id=, writes through its POST actions. 净额 = 工钱 +
// 报销 − 代收；正数我们欠他，负数他欠我们。

// 结算表的列宽（用户 2026-10-02 指出表头和数据对不上）。
// 表头和每一行各自是独立的 grid，`auto` 列按各自内容算宽 —— 表头是短中文、
// 数据是金额和按钮，两边宽度必然不同，列就永远错开。两边必须写同一套显式宽度。
const SETTLE_COLS = "minmax(0,1fr) 84px 88px 88px 96px 76px"

const TABS: Array<[ChefTabKey, string]> = [
  ["shifts", "场次"],
  // 师傅发到 213 线的短信（2026-11-11）：以前工作台里没有地方看，收件箱的 [chef] 提醒点进来就是这一页。
  ["sms", "短信"],
  ["profile", "资料 · 工价"],
  ["perf", "评价 · 准时"],
  ["docs", "证件 · 报税"],
  ["settle", "结算"],
  ["files", "文件"],
]

/** 这场的桌椅钱怎么算的：套餐按人头，单租的椅子按件，单租的桌子不给工钱（D-1106-03）。 */
/** 补差/扣款的名目在那一场里写短一点：去掉开头的日期和括号里的说明，全文放鼠标提示。 */
function adjShort(title: string | null): string {
  const t = (title ?? "").split(/[（(：:]/)[0].replace(/^\d{1,2}\/\d{1,2}\s*(周.)?\s*/, "").trim()
  return t || (title ?? "").trim() || "调整"
}

function tablePayLabel(s: ShiftRow): string {
  const p = s.setupPieces ?? { chairs: 0, tables: 0 }
  // 订单上一件都没有（老板扳成"带了"）：服务端按全场人头算套餐。
  if (!s.tableHeads && !p.chairs && !p.tables) return `桌椅 ${s.guests} 人 × $${TABLE_CHAIR_PER_HEAD_CENTS / 100}`
  return [
    s.tableHeads > 0 ? `桌椅 ${s.tableHeads} 人 × $${TABLE_CHAIR_PER_HEAD_CENTS / 100}` : "",
    p.chairs > 0 ? `单租椅子 ${p.chairs} 把 × $${CHAIR_ONLY_CENTS / 100}` : "",
    p.tables > 0 ? `单租桌子 ${p.tables} 张${TABLE_ONLY_CENTS ? ` × $${TABLE_ONLY_CENTS / 100}` : "（不给工钱）"}` : "",
  ]
    .filter(Boolean)
    .join(" + ")
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "")
    r.onerror = () => reject(new Error("read failed"))
    r.readAsDataURL(file)
  })
}

export function ChefDialog({
  adminKey,
  chefId,
  initialTab,
  settings,
  viewerRole,
  sensitive,
  onClose,
  onChanged,
  onOpenOrder,
  onCall,
}: {
  adminKey: string
  chefId: string
  initialTab?: ChefTabKey | null
  settings: WorkbenchSettings
  viewerRole: "owner" | "agent" | null
  sensitive: boolean
  onClose: () => void
  onChanged: () => Promise<void> | void
  onOpenOrder: (id: string) => void
  onCall: (phone: string) => void
}) {
  const owner = viewerRole === "owner"
  const hiddenTab = (k: ChefTabKey) => !sensitive && (k === "docs" || k === "settle")
  const [tab, setTab] = useState<ChefTabKey>(initialTab && !hiddenTab(initialTab) ? initialTab : "shifts")
  const [d, setD] = useState<ChefDetail | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  // 已结的场默认收起（老板 2026-10-23：九月结过的还一大串摆在本期结算里，框太长）。要撤销时点开。
  const [showSettled, setShowSettled] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const today = ptToday()
  const thisWeekStart = weekStartOf(today)
  const [week, setWeek] = useState(thisWeekStart)
  const [settleView, setSettleView] = useState<"week" | "month">("week")
  const [fileFilter, setFileFilter] = useState<"all" | ChefFile["kind"]>("all")
  const [statement, setStatement] = useState<{ url: string; net: number; kind?: "reviews" } | null>(null)
  // 结算时好评要不要一起结（2026-11-09 老板）。发过的对账单带了好评，就默认勾上。
  const [withReviews, setWithReviews] = useState(false)
  // 找零（老板 2026-11-15「他给我 550 的话我要找多少」）：只算给人看，不存。
  const [tendered, setTendered] = useState("")
  const [profile, setProfile] = useState<Record<string, string>>({})
  const [docs, setDocs] = useState<Record<string, string>>({})
  const [skills, setSkills] = useState<string[]>([])
  const [areas, setAreas] = useState<string[]>([])
  const [perfForm, setPerfForm] = useState<{ open: boolean; date: string; customer: string; review: "good" | "bad" | ""; late: string; comment: string; orderId: string }>({ open: false, date: today, customer: "", review: "", late: "0", comment: "", orderId: "" })
  const [uploadKind, setUploadKind] = useState<ChefFile["kind"]>(sensitive ? "receipt" : "photo")
  const [uploadAmount, setUploadAmount] = useState("")
  const [uploadTitle, setUploadTitle] = useState("")
  const fileRef = useRef<HTMLInputElement | null>(null)

  const load = useCallback(async () => {
    try {
      const r = await adminJson<ChefDetail & { ok: boolean }>(adminKey, `/api/admin/chefs?id=${encodeURIComponent(chefId)}`)
      setD(r)
      if (r.draft) setWithReviews((r.draft.review_cents ?? 0) > 0)
      const c = r.chef
      setProfile({ display_name: c.display_name ?? c.full_name ?? "", full_name: c.full_name ?? "", phone: c.phone ?? "", email: c.email ?? "", wechat: c.wechat ?? "", base: String((c.base_pay_cents ?? 0) / 100), head_from: String(c.head_from ?? 0), per_head: String((c.per_head_cents ?? 0) / 100), billing_cycle: c.billing_cycle ?? "weekly", notes: c.notes ?? "", status: c.status, role: c.role ?? "chef", pay_start_date: c.pay_start_date ?? "" })
      // 后勤没有场次和评价这两页。
      if (c.role === "logistics") setTab((t) => (t === "shifts" || t === "perf" ? (r.sensitive === false ? "profile" : "settle") : t))
      setSkills(c.skills ?? [])
      setAreas(c.areas ?? [])
      setDocs({ food_handler_no: c.food_handler_no ?? "", food_handler_exp: c.food_handler_exp ?? "", id_type: c.id_type ?? "", id_last4: c.id_last4 ?? "", id_exp: c.id_exp ?? "", tax_form: c.tax_form ?? "W-9", tax_legal_name: c.tax_legal_name ?? "", tax_id_last4: c.tax_id_last4 ?? "", tax_address: c.tax_address ?? "" })
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "读取失败")
    }
  }, [adminKey, chefId])
  useEffect(() => {
    void load()
  }, [load])

  const post = async (label: string, body: Record<string, unknown>, ok?: string) => {
    setBusy(label)
    setMsg(null)
    try {
      const r = await adminJson<{ ok: boolean; error?: string } & Record<string, unknown>>(adminKey, "/api/admin/chefs", { body })
      if (!r.ok) throw new Error(r.error ?? "失败")
      await Promise.all([load(), onChanged()])
      if (ok) setMsg(ok)
      return r
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "失败")
      return null
    } finally {
      setBusy(null)
    }
  }

  const c = d?.chef
  const isLogi = c?.role === "logistics"
  const name = c ? (c.display_name ?? c.full_name ?? "").trim() || "未命名" : "…"
  const shifts = useMemo(() => (d?.shifts ?? []).filter((s) => s.orderStatus !== "cancelled"), [d])
  const upcoming = shifts.filter((s) => s.date >= today).length
  const monthDone = shifts.filter((s) => s.date < today && s.date.slice(0, 7) === today.slice(0, 7)).length
  const weekEnd = addDays(week, 6)
  const weekShifts = useMemo(() => shifts.filter((s) => s.date >= week && s.date <= weekEnd).sort((a, b) => a.date.localeCompare(b.date) || (a.eventStart ?? "").localeCompare(b.eventStart ?? "")), [shifts, week, weekEnd])
  const weekTitle = week === thisWeekStart ? "本周" : week === addDays(thisWeekStart, -7) ? "上周" : week === addDays(thisWeekStart, 7) ? "下周" : `${md(week)} 那周`

  // 派对办完才知道尾款进谁口袋，所以"办完了"用的是真实结束时间，不是日历天。
  const done = useMemo(() => shifts.filter((s) => s.partyOver), [shifts])
  const byDate = (a: ShiftRow, b: ShiftRow) => a.date.localeCompare(b.date)
  // 办完了、还没说尾款怎么收的：只欠一个动作，先不算钱。
  const pendingMethod = useMemo(() => done.filter((s) => !s.settledAt && !s.method).sort(byDate), [done])
  // 能结的：确认过收款方式的都算——包括"提前结算"标成代收现金的明天那场
  // （周日并进周六一起结，2026-09-28 用户定）。
  const openRows = useMemo(() => shifts.filter((s) => !s.settledAt && !!s.method && s.orderStatus !== "cancelled").sort(byDate), [shifts])
  // 还没办、也还没提前确认的场。
  const notYetHeld = useMemo(() => shifts.filter((s) => !s.partyOver && !s.settledAt && !s.method && s.orderStatus !== "cancelled").sort(byDate), [shifts])
  const settledRecent = useMemo(() => shifts.filter((s) => s.settledAt && Date.now() - Date.parse(s.settledAt) < 60 * 86400000).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 12), [shifts])
  const approvedReimb = (d?.files ?? []).filter((f) => f.kind === "receipt" && f.status === "approved")
  const pendingReceipts = (d?.files ?? []).filter((f) => f.kind === "receipt" && f.status === "pending")
  // 补差 / 扣款：结过的场事后算错了，在下一期加一行（chef_files kind=other，金额带正负号）。
  const approvedAdjust = (d?.files ?? []).filter((f) => f.kind === "other" && f.status === "approved" && f.amount_cents != null)
  const adjustTotal = approvedAdjust.reduce((a, f) => a + (f.amount_cents ?? 0), 0)
  // 挂了单号、那一场又在本期里的补差/扣款，放进那一场那一行（老板 2026-12-07「以后这个得分摊到每单里去看 不然注意不到」）；
  // 净额合计不变，下面的补差列表只剩挂不上的。
  const adjustByOrder = useMemo(() => {
    const open = new Set(openRows.map((s) => s.orderId))
    const by = new Map<string, typeof approvedAdjust>()
    for (const f of approvedAdjust) if (f.order_id && open.has(f.order_id)) by.set(f.order_id, [...(by.get(f.order_id) ?? []), f])
    return by
  }, [openRows, approvedAdjust])
  const looseAdjust = approvedAdjust.filter((f) => !(f.order_id && adjustByOrder.has(f.order_id)))
  const payTotal = openRows.reduce((a, s) => a + (s.paySettledAt ? 0 : s.payCents), 0)
  const tablesTotal = openRows.reduce((a, s) => a + s.tablesCents, 0)
  const travelTotal = openRows.reduce((a, s) => a + s.travelCents, 0)
  const prepFeeTotal = openRows.reduce((a, s) => a + (s.prepFeeCents ?? 0), 0)
  const pendingReviews = (d?.reviews ?? []).filter((r) => !r.settlement_id)
  const reviewTotal = pendingReviews.reduce((a, r) => a + r.cents, 0)
  const cashTotal = openRows.reduce((a, s) => a + s.cashCents, 0)
  const tipTotal = openRows.reduce((a, s) => a + s.cardTipCents, 0)
  const reimbTotal = approvedReimb.reduce((a, f) => a + (f.amount_cents ?? 0), 0)
  // 好评默认不进周结（2026-09-28 起每月单独出单，见下方好评卡）；勾了"好评一起结"就并进这一期（2026-11-09）。
  const reviewIn = withReviews && pendingReviews.length > 0 ? reviewTotal : 0
  const net = payTotal + tablesTotal + travelTotal + reimbTotal + adjustTotal + tipTotal + reviewIn - cashTotal - prepFeeTotal
  const perf = d?.performance ?? []
  const good = perf.filter((p) => p.review === "good").length
  const bad = perf.filter((p) => p.review === "bad").length
  const lateN = perf.filter((p) => p.late_minutes > 0).length
  const income = useMemo(() => {
    const g = new Map<string, { k: string; shifts: number; guests: number; pay: number; cash: number }>()
    for (const s of done) {
      const k = settleView === "week" ? weekStartOf(s.date) : s.date.slice(0, 7)
      const row = g.get(k) ?? { k, shifts: 0, guests: 0, pay: 0, cash: 0 }
      row.shifts += 1
      row.guests += s.shareHeads ?? s.share
      row.pay += s.payCents
      row.cash += s.cashCents
      g.set(k, row)
    }
    const rows = Array.from(g.values()).sort((a, b) => b.k.localeCompare(a.k)).slice(0, 12)
    const max = Math.max(1, ...rows.map((r) => r.pay))
    return rows.map((r) => ({ ...r, label: settleView === "week" ? `${md(r.k)} – ${md(addDays(r.k, 6))}` : `${r.k.slice(0, 4)} 年 ${Number(r.k.slice(5))} 月`, sub: settleView === "week" ? (r.k === thisWeekStart ? "本周" : r.k === addDays(thisWeekStart, -7) ? "上周" : "") : r.k === today.slice(0, 7) ? "本月" : "", w: `${Math.round((100 * r.pay) / max)}%` }))
  }, [done, settleView, thisWeekStart, today])
  const ytdPay = done.filter((s) => s.date.slice(0, 4) === today.slice(0, 4)).reduce((a, s) => a + s.payCents, 0)
  const dstate = c ? docState(c, today) : null
  const files = (d?.files ?? []).filter((f) => fileFilter === "all" || f.kind === fileFilter)

  const saveProfile = () =>
    post("profile", {
      action: "update_profile",
      id: chefId,
      fields: { display_name: profile.display_name, full_name: profile.full_name, phone: profile.phone, email: profile.email, wechat: profile.wechat, notes: profile.notes, base_pay_cents: Math.round(Number(profile.base) * 100) || 0, head_from: Number(profile.head_from) || 0, per_head_cents: Math.round(Number(profile.per_head) * 100) || 0, billing_cycle: profile.billing_cycle, status: profile.status, skills, areas, role: profile.role, },
    }, "已保存")
  const saveDocs = () => post("docs", { action: "update_docs", id: chefId, fields: docs }, "已保存")
  // Not through post(): the dialog has nothing to reload once the chef is gone.
  const deleteChef = async () => {
    if (!(await askConfirm({ title: "删除员工", message: `删掉「${name}」？派单、文件、评价会一起删除，不可恢复。有结算记录的员工删不了，只能停用。`, okLabel: "删除", danger: true }))) return
    setBusy("delete")
    setMsg(null)
    try {
      const r = await adminJson<{ ok: boolean; error?: string }>(adminKey, "/api/admin/chefs", { body: { action: "delete_chef", id: chefId } })
      if (!r.ok) throw new Error(r.error ?? "失败")
      await onChanged()
      onClose()
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "失败")
      setBusy(null)
    }
  }
  const addPerf = () =>
    post("perf", { action: "add_perf", id: chefId, event_date: perfForm.date, customer_label: perfForm.customer, review: perfForm.review || null, late_minutes: Number(perfForm.late) || 0, comment: perfForm.comment, order_id: perfForm.orderId || undefined }, "已记录").then(() => setPerfForm({ ...perfForm, open: false, comment: "", late: "0", review: "" }))
  // 先发对账单、师傅口头确认交钱、再结清（老板 2026-11-09）。发 = 按现在的数存一张"待结清"
  // 的单子，场次不动；再发一次就按最新的数重算同一张，链接不变。
  const draft = d?.draft ?? null
  const draftStale = !!draft && draft.net_cents !== net
  const nothingToSettle = openRows.length === 0 && approvedReimb.length === 0 && approvedAdjust.length === 0 && reviewIn === 0
  const sendDraft = async () => {
    if (nothingToSettle) return
    const r = await post("draft", { action: "draft_statement", id: chefId, include_reviews: reviewIn > 0 })
    if (r?.statementUrl) await sendStatement(String(r.statementUrl), Number(r.netCents ?? 0), "draft")
  }
  const settleAll = async () => {
    if (nothingToSettle) return
    const what = net > 0 ? `付给 ${name} ${money(net)}` : net < 0 ? `向 ${name} 收 ${money(-net)}` : "标记已结清"
    const sent = !draft
      ? "\n\n还没给师傅发过对账单。"
      : draftStale
        ? `\n\n注意：发给师傅的对账单是 ${draft.net_cents >= 0 ? `付他 ${money(draft.net_cents)}` : `他交回 ${money(-draft.net_cents)}`}，之后有改动，现在是上面这个数。结清按现在的数，他手里的链接也会变成现在的数。`
        : ""
    const method = await askPrompt({ title: "结清本期", message: `${what}，结清 ${openRows.length} 场 + ${approvedReimb.length} 张报销${approvedAdjust.length ? ` + ${approvedAdjust.length} 笔补差/扣款` : ""}${reviewIn ? ` + ${pendingReviews.length} 条好评` : ""}。${sent}`, placeholder: "付款方式：Zelle / Venmo / 现金 / 转账", defaultValue: "Zelle", okLabel: "结清" })
    if (method === null) return
    const r = await post("settle", { action: "settle", id: chefId, method, note: "", include_reviews: reviewIn > 0 }, draft ? "本期已结清——师傅手里那条对账单链接不变，已变成已结清" : "本期已结清")
    if (r?.statementUrl) setStatement({ url: String(r.statementUrl), net: Number(r.netCents ?? 0) })
  }
  // 后勤周结：到今天为止办了的单 × 人头单价 + 已批准的报销。
  const settleLogistics = async () => {
    const open = d?.logistics?.open ?? []
    if (open.length === 0 && approvedReimb.length === 0) return
    const total = open.reduce((a, r) => a + r.cents, 0) + reimbTotal
    const method = await askPrompt({ title: "结清本期", message: `付给 ${name} ${money(total)}：${open.length} 单${approvedReimb.length ? ` + ${approvedReimb.length} 张报销` : ""}。`, placeholder: "付款方式：Zelle / Venmo / 现金 / 转账", defaultValue: "现金", okLabel: "结清" })
    if (method === null) return
    await post("settle", { action: "settle_logistics", id: chefId, method }, "本期已结清")
  }
  const markLogistics = (orderId: string, on: boolean) => post("mark", { action: "mark_logistics", id: chefId, order_id: orderId, on })
  const unsettleLogistics = async (sid: string) => {
    if (!(await askConfirm({ title: "撤销这次结算", message: "这批单（和跟着结掉的报销）回到待结。钱要是已经付了，自己记得对一下。", okLabel: "撤销", danger: true }))) return
    await post("settle", { action: "unsettle", settlement_id: sid }, "已撤销——这批单回到待结")
  }
  // 好评奖励每月一结：单独出一张对账单，不掺周结的工钱代收。
  const settleReviews = async () => {
    if (!pendingReviews.length) return
    if (!(await askConfirm({ title: "结好评奖励", message: `把 ${pendingReviews.length} 条待结好评（${money(reviewTotal)}）单独出一张对账单，付给 ${name}？好评每月结一次，每条都带原文链接。`, okLabel: "出对账单" }))) return
    const r = await post("settle_reviews", { action: "settle_reviews", id: chefId }, "好评已结")
    if (r?.statementUrl) setStatement({ url: String(r.statementUrl), net: Number(r.netCents ?? 0), kind: "reviews" })
  }
  const unsettleReviewStatement = async (sid: string) => {
    if (!(await askConfirm({ title: "撤销好评对账单", message: "链接作废，这批好评回到待结（可改可重记）。", okLabel: "撤销", danger: true }))) return
    await post("unsettle_rev", { action: "unsettle", settlement_id: sid }, "已撤销——好评回到待结")
  }
  const settleOne = async (s: ShiftRow) => {
    // 单场结不互抵（刷卡场我们给他、现金场他给我们会各出一张单）。周六晚
    // 正常收账用底下"付给厨师并结清"，全周一个数（2026-09-28 用户强调）。
    const n = shiftNet(s)
    const what = n > 0 ? `付给师傅 ${money(n)}` : n < 0 ? `师傅交回 ${money(-n)}` : "两清"
    if (!(await askConfirm({ title: "只结这一场？", message: `单独结 ${s.customer ?? ""} ${md(s.date)}：${what}。

注意：单场结不和其它场互抵——整周互抵一个数请用下面的"付给厨师并结清"。`, okLabel: "只结这一场" }))) return
    const r = await post(`settle:${s.assignmentId}`, { action: "settle", id: chefId, assignment_ids: [s.assignmentId] }, "这一场已结")
    if (r?.statementUrl) setStatement({ url: String(r.statementUrl), net: Number(r.netCents ?? 0) })
  }
  const unsettle = (s: ShiftRow) => post(`unsettle:${s.assignmentId}`, { action: "unsettle", assignment_id: s.assignmentId }, "已撤销")
  // 周六晚结账时师傅明天还有一台：提前结算 = 按"师傅代收现金"把整场
  // 结进本期（工钱+桌椅+路费 − 代收尾款），2026-09-28 用户定。办完如果
  // 实际是刷卡，回来撤销这场重记。
  // 这场师傅该代收多少：订单还挂着尾款就是尾款；尾款已经登记过了（点过一次
  // 现金代收、又改回待确认——订单那头的"已收"不会跟着撤），就是上次记的那个数。
  // 2026-10-10：Gary / Maribel 那台第二次点时尾款是 0，页面反过来问老板收了多少。
  const cashDueOf = (s: ShiftRow) => ((s.balanceDueCents ?? 0) > 0 ? (s.balanceDueCents ?? 0) : s.cashCents ?? 0)

  const settleAhead = async (s: ShiftRow) => {
    const due = cashDueOf(s)
    let cash: number
    if (due > 0) {
      if (!(await askConfirm({ title: "提前结算", message: `${s.customer ?? ""} ${md(s.date)} 还没办，按“师傅代收现金 ${money(due)}”确认，并入本期和其它场一起结清互抵。订单同步登记为已收；办完若实际是刷卡，点行里的方式改回。`, okLabel: "并入本期" }))) return
      cash = due / 100
    } else {
      const raw = await askPrompt({ title: "提前结算", message: `${s.customer ?? ""} ${md(s.date)}：这单没有挂着的尾款。师傅将代收多少（美元）？`, placeholder: "0.00", inputMode: "decimal", okLabel: "确认" })
      if (raw === null) return
      cash = Number(raw) || 0
    }
    const r = await post(`m:${s.assignmentId}`, { action: "set_settlement", assignment_id: s.assignmentId, method: "cash", cash_collected: cash }, "已并入本期——用下面“付给厨师并结清”一起出对账单")
    if (r?.orderSync) setMsg(`已并入本期 · ${String(r.orderSync)}`)
  }

  const setMethod = async (s: ShiftRow, m: SettleMethod) => {
    if (m === "cash") {
      // 师傅代收的就是尾款，不用问金额（2026-09-28 用户定）。尾款未知才手输；
      // 事后要改数点"代收"那一格。
      const due = cashDueOf(s)
      let cash: number
      if (due > 0) {
        if (!(await askConfirm({ title: METHOD_LABELS.cash, message: `${s.customer ?? ""} ${md(s.date)}：代收 = 应收尾款 $${(due / 100).toFixed(2)}，记录？订单会同步登记为已收。`, okLabel: "记录" }))) return
        cash = due / 100
      } else {
        const raw = await askPrompt({ title: METHOD_LABELS.cash, message: `${s.customer ?? ""} ${md(s.date)}：这单没有挂着的尾款，师傅实际收了多少（美元）？`, defaultValue: s.cashCents ? (s.cashCents / 100).toFixed(2) : "", placeholder: "0.00", inputMode: "decimal", okLabel: "记录" })
        if (raw === null) return
        cash = raw.trim() === "" ? 0 : Number(raw)
      }
      const r = await post(`m:${s.assignmentId}`, { action: "set_settlement", assignment_id: s.assignmentId, method: "cash", cash_collected: cash }, "已记录")
      if (r?.orderSync) setMsg(String(r.orderSync))
      return
    }
    if (m === "card") return cardFlow(s)
    const r = await post(`m:${s.assignmentId}`, { action: "set_settlement", assignment_id: s.assignmentId, method: m }, "已记录")
    if (r?.orderSync) setMsg(String(r.orderSync))
  }

  // 刷卡：先按 pi_ 查这单的实刷（总额 / 税 / 手续费 / 净额），
  // 小费 = 净额 − 应收尾款，算好了给老板确认，不用再去后台导表。
  // v1 单扣 4%；v2 单（10-06 起，D-1006-05）扣派对地址的销售税（发票引擎给）和
  // 刷卡手续费 3%——税率还是默认值时提醒先在发票里 Re-rate。
  const cardFlow = async (s: ShiftRow) => {
    setBusy(`m:${s.assignmentId}`)
    setMsg(null)
    let look: { found?: boolean; grossCents?: number; feeCents?: number; taxCents?: number; terms?: string; taxRateLabel?: string | null; taxRateSource?: string; chosenTipCents?: number | null; duplicateCashCents?: number; netCents?: number; balanceRefCents?: number; tipCents?: number; tipTotalCents?: number; tipShareN?: number; tipShareNames?: string[]; tipShareUnits?: number[] | null; tipSharer?: boolean; grossShareCents?: number; taxShareCents?: number; feeShareCents?: number; paymentId?: string; paymentCount?: number; reason?: string } | null = null
    try {
      look = await adminJson(adminKey, "/api/admin/chefs", { body: { action: "card_lookup", assignment_id: s.assignmentId } })
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "查不到 Stripe")
    } finally {
      setBusy(null)
    }
    const v2 = look?.terms === "v2_by_method"
    // 一单分几笔刷，实刷是这几笔加起来（Ethlyn RH-20261023-1733 11-28：$2,600 + $265）。
    const parts = (look?.paymentCount ?? 1) > 1 ? `（${look?.paymentCount} 笔刷卡加起来）` : ""
    // 同一场几位主厨：卡上小费平分，下面默认填的是这一位的那份（老板 2026-12-06，Kande 12/5）。
    // 派工上记了不一样的人头就按人头比分（老板 2026-12-15 Steven / Sisi 26 / 15）。
    const shareN = look?.found ? (look.tipShareN ?? 1) : 1
    const shareNames = (look?.tipShareNames ?? []).join("、")
    const units = look?.found && shareN > 1 && look.tipShareUnits?.length === shareN ? look.tipShareUnits : null
    const byHead = units ? units.map((u, i) => `${look?.tipShareNames?.[i] ?? "?"} ${u}`).join(" / ") : ""
    const howSplit = units ? `按人头 ${byHead} 分` : `${shareN} 位平分`
    const splitLine =
      look?.found && shareN > 1
        ? look.tipSharer === false
          ? `这位是一口价，不参与分：卡上小费 ${money(look.tipTotalCents ?? 0)} 归 ${shareNames} ${units ? `按人头（${byHead}）分` : "平分"}`
          : units
            ? `${shareN} 位师傅按人头分（${byHead}）：小费共 ${money(look.tipTotalCents ?? 0)}，这位 ${money(look.tipCents ?? 0)}`
            : `${shareN} 位师傅平分${shareNames ? `（${shareNames}）` : ""}：小费共 ${money(look.tipTotalCents ?? 0)}，这位 ${money(look.tipCents ?? 0)}`
        : null
    const lines = look?.found
      ? [
          v2
            ? `实刷 ${money(look.grossCents ?? 0)}${parts} − 消费税${look.taxRateLabel ? ` ${look.taxRateLabel}` : ""} ${money(look.taxCents ?? 0)} − 刷卡手续费（3%）${money(look.feeCents ?? 0)} = 净额 ${money(look.netCents ?? 0)}`
            : `实刷 ${money(look.grossCents ?? 0)}${parts} − 手续费 4% ${money(look.feeCents ?? 0)} = 净额 ${money(look.netCents ?? 0)}`,
          v2 && look.taxRateSource !== "address" ? "⚠ 税率是估的（发票还没按派对地址定税率）——先在发票里 Re-rate，再记这笔" : null,
          `应收尾款 ${money(look.balanceRefCents ?? 0)}`,
          typeof look.chosenTipCents === "number" ? `客人在付款页填的小费 ${money(look.chosenTipCents)}` : null,
          look.duplicateCashCents ? `⚠ 这单还登记着一笔现金尾款 ${money(look.duplicateCashCents)}，和这笔刷卡重复了——上面的应收尾款已经按没收过现金算` : null,
          splitLine,
        ].filter(Boolean).join("\n")
      : look?.reason ?? "这单查不到 Stripe 付款，金额自己填。"
    const raw = await askPrompt({
      title: METHOD_LABELS.card,
      message: `${s.customer ?? ""} ${md(s.date)}\n${lines}\n\n${shareN > 1 ? `给这位师傅的小费（净额 − 应收尾款，${howSplit}）：` : "给师傅的小费（净额 − 应收尾款）："}`,
      defaultValue: ((look?.tipCents ?? 0) / 100).toFixed(2),
      placeholder: "0.00",
      inputMode: "decimal",
      okLabel: "记录",
    })
    if (raw === null) return
    await post(
      `m:${s.assignmentId}`,
      {
        action: "set_settlement",
        assignment_id: s.assignmentId,
        method: "card",
        // Several chefs on the party: this chef's share of the card, so the
        // statement's "net − balance = tip" line adds up to their own share
        // (the API sends the whole card when there is one chef).
        card_gross: look?.found ? (look.grossShareCents ?? look.grossCents ?? 0) / 100 : undefined,
        // card_fee_cents is "what comes off the card before the tip" on the
        // statement (components/chef/statement.tsx): v1 the 4%; v2 the sales
        // tax plus the 3% processing. Sending the fee alone made the v2
        // statement print the after-tax figure a whole tax too high.
        card_fee: look?.found ? ((look.feeShareCents ?? look.feeCents ?? 0) + (v2 ? (look.taxShareCents ?? look.taxCents ?? 0) : 0)) / 100 : undefined,
        card_tip: raw.trim() === "" ? 0 : Number(raw),
        ref: look?.paymentId,
      },
      "已记录",
    )
  }

  const clearMethod = (s: ShiftRow) => post(`m:${s.assignmentId}`, { action: "set_settlement", assignment_id: s.assignmentId, method: null }, "已改回待确认")

  // 修正代收金额（极少用：师傅少收/多收了）。正常路径是一键"师傅代收现金"。
  const promptCash = async (s: ShiftRow) => {
    const raw = await askPrompt({ title: "改代收金额", message: `${s.customer ?? ""} ${md(s.date)}：师傅实际收了多少（美元）？`, defaultValue: s.cashCents ? (s.cashCents / 100).toFixed(2) : (s.balanceDueCents ? (s.balanceDueCents / 100).toFixed(2) : ""), placeholder: "0.00", inputMode: "decimal", okLabel: "记录" })
    if (raw === null) return
    const r = await post(`m:${s.assignmentId}`, { action: "set_settlement", assignment_id: s.assignmentId, method: "cash", cash_collected: raw.trim() === "" ? 0 : Number(raw) }, "已记录")
    if (r?.orderSync) setMsg(String(r.orderSync))
  }

  // 这场一口价（老板 2026-11-13：派单不分帮手了，跟着去帮忙的在这里定工钱，比如 $200）。
  // 定了就只给这个数，人头/桌椅/路费都不算，也不参与平分。留空 = 取消，回到按人头算。
  const promptFixed = async (s: ShiftRow) => {
    const raw = await askPrompt({
      title: "这场一口价",
      message: `${s.customer ?? ""} ${md(s.date)}：这场给多少（美元，全包）？人头、桌椅、路费都不再另算，也不跟同场的师傅平分人头。留空 = 取消一口价。`,
      defaultValue: s.payFixedCents != null ? (s.payFixedCents / 100).toFixed(0) : "",
      placeholder: "200",
      inputMode: "decimal",
      okLabel: "保存",
    })
    if (raw === null) return
    await post(`fixed:${s.assignmentId}`, { action: "set_fixed_pay", assignment_id: s.assignmentId, amount: raw.trim() === "" ? null : Number(raw) }, raw.trim() === "" ? "已取消一口价" : "已保存")
  }

  // 发票没写但实际带了桌椅（或反过来）：手动扳一下。
  const toggleTables = async (s: ShiftRow) => {
    const to = !s.hasTables
    if (!(await askConfirm({ title: "桌椅", message: `${s.customer ?? ""} ${md(s.date)}：改成${to ? `带桌椅（$4 × ${s.tableHeads || s.guests} 人）` : "不带桌椅（这一行记 $0）"}？`, okLabel: "确定" }))) return
    await post(`tables:${s.assignmentId}`, { action: "set_tables", assignment_id: s.assignmentId, has_tables: to })
  }

  // 每周在 Google/Yelp 搜师傅名字搜到的好评，一条一条记进来。
  const addReview = async () => {
    const platform = await askPrompt({ title: "记一条好评", message: `搜 "${name}" 搜到的这条在哪个平台？填 google / yelp`, defaultValue: "google", okLabel: "下一步" })
    if (platform === null) return
    const reviewer = await askPrompt({ title: "评价人", message: "评价人显示的名字（照抄，方便对账）", placeholder: "如 Maria H.", okLabel: "下一步" })
    if (reviewer === null) return
    const date = await askPrompt({ title: "评价日期", message: "评价显示的日期（YYYY-MM-DD，不确定就用今天）", defaultValue: today, okLabel: "下一步" })
    if (date === null) return
    const photoAns = await askPrompt({ title: "带图吗？", message: "带图 $3，无图 $2。带图填 y，无图填 n", defaultValue: "n", okLabel: "下一步" })
    if (photoAns === null) return
    const hasPhoto = /^(y|yes|是|带)/i.test(photoAns.trim())
    const url = await askPrompt({ title: "评价链接", message: "这条评价的链接（对账单里能点开看原文；没有可留空）", placeholder: "https://…", defaultValue: "", okLabel: "记录" })
    if (url === null) return
    await post("add_review", { action: "add_review", id: chefId, platform: platform.trim().toLowerCase() === "yelp" ? "yelp" : platform.trim().toLowerCase() === "other" ? "other" : "google", reviewer, review_date: date.trim(), has_photo: hasPhoto, url: url.trim() || undefined }, "好评已记")
  }
  const deleteReview = async (id: string) => {
    if (!(await askConfirm({ title: "删掉这条好评", message: "只删还没结算的记录。", okLabel: "删除", danger: true }))) return
    await post("del_review", { action: "delete_review", review_id: id })
  }

  const upload = async (file: File) => {
    if (file.size > 8 * 1024 * 1024) {
      setMsg("文件太大（8 MB 以内）")
      return
    }
    setBusy("upload")
    try {
      const data = await fileToBase64(file)
      const r = await adminJson<{ ok: boolean; error?: string }>(adminKey, "/api/admin/chefs", {
        body: { action: "upload", id: chefId, kind: uploadKind, title: uploadTitle.trim() || file.name, amount_cents: uploadKind === "receipt" ? Math.round(Number(uploadAmount) * 100) || 0 : undefined, file: { name: file.name, type: file.type, data } },
      })
      if (!r.ok) throw new Error(r.error ?? "上传失败")
      setUploadAmount("")
      setUploadTitle("")
      await Promise.all([load(), onChanged()])
      setMsg("已上传")
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "上传失败")
    } finally {
      setBusy(null)
    }
  }
  const viewFile = async (f: ChefFile) => {
    // Safari（iPad）只放行点击当下开的窗口：先开空白页，拿到链接再跳过去（2026-11-26）。
    const w = window.open("", "_blank")
    if (w) w.opener = null
    try {
      const r = await adminJson<{ ok: boolean; url?: string }>(adminKey, `/api/admin/chefs?file=${encodeURIComponent(f.id)}`)
      if (r.url && w) w.location.href = r.url
      else if (r.url) window.open(r.url, "_blank", "noopener")
      else w?.close()
    } catch (e) {
      w?.close()
      setMsg(e instanceof Error ? e.message : "打不开")
    }
  }
  // 结清之后把明细页链接发给师傅：他打开能看到每一场每一条怎么算的。
  const sendStatement = async (url: string, netCents: number, kind?: "reviews" | "draft") => {
    if (!c?.phone) {
      setMsg("没有电话")
      return
    }
    // 师傅的对账单短信用中文（2026-09-28 用户定），页面本身也默认中文。
    const who = netCents >= 0 ? `公司付你 $${(netCents / 100).toFixed(2)}` : `请交回公司 $${(-netCents / 100).toFixed(2)}`
    const body =
      kind === "reviews"
        ? `Real Hibachi ${name} 好评奖励对账单，提到你的每条评价都列在里面（点开有原文链接）：${url}
合计：${who}。哪一条对不上直接回这条短信。`
        : kind === "draft"
          ? `Real Hibachi ${name} 本周对账单，每一场每一笔都列在里面，请核对：${url}
合计：${who}。没问题回个"好"；哪一行对不上直接回这条短信。`
          : `Real Hibachi ${name} 本周对账单，每一场每一笔都列在里面：${url}
合计：${who}。哪一行对不上直接回这条短信。`
    if (!(await askConfirm({ title: "发对账单", message: `发给 ${prettyPhone(c.phone)}？\n\n${body}`, okLabel: "发送" }))) return
    setBusy("statement")
    try {
      await adminJson(adminKey, "/api/admin/sms-thread", { body: { phone: c.phone, body, force: true } })
      setMsg("对账单已发")
    } catch (e) {
      setMsg(e instanceof AdminApiError ? e.message : "发送失败")
    } finally {
      setBusy(null)
    }
  }

  const toggleIn = (list: string[], v: string, set: (l: string[]) => void) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v])
  const NetSpan = ({ n }: { n: number }) => <span style={{ color: n < 0 ? "var(--color-accent-700)" : undefined }}>{n >= 0 ? "+" : "−"}{money(Math.abs(n))}</span>

  return (
    <Dialog onClose={onClose} width={720}>
      <DialogHead
        title={name}
        tags={
          c ? (
            <span style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>
              {isLogi ? <>后勤（兼职）· 按她做的单人头结{d?.logistics ? ` · 待结 ${d.logistics.open.length} 单` : ""}</> : <>{(c.areas ?? []).join(" / ") || "区域未填"} · 接下来 {upcoming} 场 · 本月已办 {monthDone} 场</>}{c.status !== "active" ? " · 已停用" : ""}
            </span>
          ) : null
        }
        lines={c ? [<>{prettyPhone(c.phone)} · 微信 {c.wechat || "—"}</>] : []}
        actions={
          c?.phone ? (
            <button type="button" className="btn btn-primary" onClick={() => onCall(c.phone!)}>
              {PhoneIcon} 打电话
            </button>
          ) : null
        }
        onClose={onClose}
      />
      <div style={{ display: "flex", flexWrap: "wrap", padding: "0 20px", borderBottom: "2px solid var(--color-divider)", flexShrink: 0 }}>
        {TABS.filter(([k]) => !hiddenTab(k) && !(isLogi && (k === "shifts" || k === "perf"))).map(([k, label]) => (
          <button key={k} type="button" className="wb-tab" aria-current={tab === k ? "page" : undefined} onClick={() => setTab(k)} style={{ marginRight: 20 }}>
            {k === "profile" && !sensitive ? "资料" : label}
            {k === "files" && pendingReceipts.length ? <span className="wb-badge">{pendingReceipts.length}</span> : null}
            {k === "docs" && dstate && dstate.level !== "ok" ? <span className="wb-badge">!</span> : null}
          </button>
        ))}
      </div>
      <div className="dialog-col" style={{ gap: 18 }}>
        {msg ? <div className="notice">{msg}</div> : null}
        {!d ? <div className="empty">读取中…</div> : null}

        {d && c && tab === "sms" ? (
          c.phone ? (
            <SmsThreadPanel
              adminKey={adminKey}
              phone={c.phone}
              peerLabel={name}
              header={
                <div className="kicker" style={{ padding: "10px 0", borderBottom: "1px solid var(--color-line)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <span>短信 · {settings.business.support_phone} · 给师傅写中文，只说事</span>
                  {/* 电话里、微信上已经说过了：这条不用再回，手机不再提醒；他再发新的照样进来。 */}
                  <button
                    type="button"
                    className="wb-chip wb-chip-sm"
                    disabled={!!busy}
                    title="到此为止：收件箱和手机都不再提醒这位师傅之前发来的。他再发新消息照样响。"
                    onClick={() => void post("ack_text", { action: "ack_text", staff_member_id: chefId }, "已标「不用回」")}
                  >
                    {busy === "ack_text" ? "…" : "不用回"}
                  </button>
                </div>
              }
            />
          ) : (
            <div className="empty">这位员工没存手机号，短信看不了也发不了。</div>
          )
        ) : null}

        {d && tab === "shifts" ? (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <button type="button" className="btn btn-secondary btn-icon" onClick={() => setWeek(addDays(week, -7))} aria-label="上一周">
                ‹
              </button>
              <button type="button" className="btn btn-secondary btn-icon" onClick={() => setWeek(addDays(week, 7))} aria-label="下一周">
                ›
              </button>
              <span style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
                {weekTitle} <span style={{ fontWeight: 400, color: "var(--color-neutral-600)" }}>{md(week)} – {md(weekEnd)}</span>
              </span>
              {week !== thisWeekStart ? (
                <button type="button" className="btn btn-ghost" style={{ fontSize: 13 }} onClick={() => setWeek(thisWeekStart)}>
                  回到本周
                </button>
              ) : null}
              <span style={{ marginLeft: "auto", fontSize: 13, whiteSpace: "nowrap" }}>
                <strong>{weekShifts.length}</strong> 场 · {weekShifts.reduce((a, s) => a + s.share, 0)} 人
              </span>
            </div>
            <div style={{ fontSize: 13, borderTop: "2px solid var(--color-divider)" }}>
              {weekShifts.length === 0 ? <div style={{ padding: "16px 0", color: "var(--color-neutral-600)" }}>这周没有派给他的场次。</div> : null}
              {weekShifts.map((s) => (
                <div key={s.assignmentId} className="wb-row" onClick={() => onOpenOrder(s.orderId)} style={{ display: "grid", gridTemplateColumns: "96px 1fr auto auto", gap: 10, padding: "9px 0", borderBottom: "1px solid var(--color-line)", alignItems: "center" }}>
                  <div>
                    <div style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
                      {md(s.date)} {dowZh(s.date)}
                    </div>
                    <div style={{ fontSize: 11, color: "var(--color-neutral-600)" }}>{s.eventStart ? s.eventStart.slice(11, 16) : ""}</div>
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div className="clamp1">
                      <strong>{s.customer ?? "客户"}</strong> <span className="mono" style={{ fontSize: 11, color: "var(--color-neutral-600)" }}>{s.orderNo}</span>
                    </div>
                    <div className="clamp1" style={{ fontSize: 12, color: "var(--color-neutral-700)" }}>
                      {s.address ?? ""}
                    </div>
                    {s.team.length > 1 ? <div style={{ fontSize: 11, color: "var(--color-accent-700)" }}>与 {s.team.filter((t) => t.id !== chefId).map((t) => t.name).join("、")} 同场 · {s.split ? `人头 ${s.split}` : "人头平分"}</div> : null}
                  </div>
                  <span style={{ whiteSpace: "nowrap", color: "var(--color-neutral-700)" }}>{s.team.length > 1 ? `${headsText(s.shareHeads ?? s.share)} / ${headsText(s.heads ?? s.guests)} 人` : `${headsText(s.heads ?? s.guests)} 人`}</span>
                  <Tag cls={s.date < today ? "tag-neutral" : "tag-ink"}>{s.date < today ? "已办" : "已派"}</Tag>
                </div>
              ))}
            </div>
            <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>点一场进订单。改派、加人在订单弹窗的"Planner · 派单"里操作。</div>
            {(d.helping ?? []).length ? (
              (() => {
                // 跟台（当帮手）：不分周，全部列出来——学徒出师数的是总台数。办过的从早到晚编号：
                // 前 APPRENTICE_WATCH 台是"看"，接着 APPRENTICE_ASSIST 台是"半独立"。
                const all = d.helping ?? []
                const done = all.filter((h) => h.done).slice().reverse()
                const nth = new Map(done.map((h, i) => [h.orderId, i + 1]))
                const need = APPRENTICE_WATCH + APPRENTICE_ASSIST
                return (
                  <div>
                    <Kicker>
                      跟台（帮手）· 已跟 {done.length} 台{all.length > done.length ? ` · 接下来 ${all.length - done.length} 台` : ""}
                    </Kicker>
                    <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginBottom: 4 }}>
                      出师要 {need} 台：先看 {APPRENTICE_WATCH} 台，再半独立 {APPRENTICE_ASSIST} 台。{done.length >= need ? "已经跟满了。" : `还差 ${need - done.length} 台。`}跟台不计工钱。
                    </div>
                    <div style={{ fontSize: 13, borderTop: "2px solid var(--color-divider)" }}>
                      {all.map((h) => {
                        const k = nth.get(h.orderId)
                        return (
                          <div key={h.orderId} className="wb-row" onClick={() => onOpenOrder(h.orderId)} style={{ display: "grid", gridTemplateColumns: "96px 1fr auto auto", gap: 10, padding: "8px 0", borderBottom: "1px solid var(--color-line)", alignItems: "center" }}>
                            <div>
                              <div style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
                                {md(h.date)} {dowZh(h.date)}
                              </div>
                              <div style={{ fontSize: 11, color: "var(--color-neutral-600)" }}>{h.time}</div>
                            </div>
                            <div style={{ minWidth: 0 }}>
                              <div className="clamp1">
                                <strong>{h.customer ?? "客户"}</strong> <span className="mono" style={{ fontSize: 11, color: "var(--color-neutral-600)" }}>{h.orderNo}</span>
                              </div>
                              <div style={{ fontSize: 12, color: "var(--color-neutral-700)" }}>跟 {h.leads.join("、") || "（主厨还没派）"}</div>
                            </div>
                            <span style={{ whiteSpace: "nowrap", color: "var(--color-neutral-700)" }}>{headsText(h.guests)} 人</span>
                            <Tag cls={h.done ? "tag-neutral" : "tag-ink"}>{k ? `第 ${k} 台 · ${k <= APPRENTICE_WATCH ? "看" : k <= need ? "半独立" : "已满"}` : "要跟"}</Tag>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })()
            ) : null}
          </>
        ) : null}

        {d && c && tab === "profile" ? (
          <>
            <div>
              <Kicker>联系方式</Kicker>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <Field label="名字">
                  <input className="input" value={profile.display_name ?? ""} disabled={!owner} onChange={(e) => setProfile({ ...profile, display_name: e.target.value })} />
                </Field>
                <Field label="全名（门禁小区给客人）">
                  <input className="input" value={profile.full_name ?? ""} disabled={!owner} onChange={(e) => setProfile({ ...profile, full_name: e.target.value })} />
                </Field>
                <Field label="电话">
                  <input className="input" value={profile.phone ?? ""} disabled={!owner} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} />
                </Field>
                <Field label="微信">
                  <input className="input" value={profile.wechat ?? ""} disabled={!owner} onChange={(e) => setProfile({ ...profile, wechat: e.target.value })} />
                </Field>
                <Field label="邮箱">
                  <input className="input" value={profile.email ?? ""} disabled={!owner} onChange={(e) => setProfile({ ...profile, email: e.target.value })} />
                </Field>
              </div>
            </div>
{sensitive && isLogi ? (
            <div>
              <Kicker>工价配置 · 按订单人头</Kicker>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <Field label="每人头 $">
                  <input className="input" type="number" value={profile.per_head ?? ""} disabled={!owner} onChange={(e) => setProfile({ ...profile, per_head: e.target.value })} />
                </Field>
              </div>
              <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 6 }}>兼职，只算在"结算"页勾给她的单：大人算 1、收费小孩算 0.5、免费小孩不计。27 个大人的单 = {money(27 * (Math.round(Number(profile.per_head) * 100) || 0))}。每周日结一次。</div>
            </div>
) : null}
{sensitive && !isLogi ? (
            <div>
              <Kicker>工价配置</Kicker>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
                <Field label="每场底价 $">
                  <input className="input" type="number" value={profile.base ?? ""} disabled={!owner} onChange={(e) => setProfile({ ...profile, base: e.target.value })} />
                </Field>
                <Field label="超过多少人开始加">
                  <input className="input" type="number" value={profile.head_from ?? ""} disabled={!owner} onChange={(e) => setProfile({ ...profile, head_from: e.target.value })} />
                </Field>
                <Field label="每加一人 $">
                  <input className="input" type="number" value={profile.per_head ?? ""} disabled={!owner} onChange={(e) => setProfile({ ...profile, per_head: e.target.value })} />
                </Field>
              </div>
              <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 6 }}>
                现在：{rateLabel({ base_pay_cents: Math.round(Number(profile.base) * 100) || 0, head_from: Number(profile.head_from) || 0, per_head_cents: Math.round(Number(profile.per_head) * 100) || 0 })} · 20 人一场 = {money(chefPayCents({ base_pay_cents: Math.round(Number(profile.base) * 100) || 0, head_from: Number(profile.head_from) || 0, per_head_cents: Math.round(Number(profile.per_head) * 100) || 0 }, 20))}
              </div>
            </div>
) : null}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
{sensitive && !isLogi ? (
              <Field label="结算周期">
                <select className="input" value={profile.billing_cycle ?? "weekly"} disabled={!owner} onChange={(e) => setProfile({ ...profile, billing_cycle: e.target.value })}>
                  {Object.entries(BILLING_LABELS).map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </select>
              </Field>
) : null}
              <Field label="状态">
                <select className="input" value={profile.status ?? "active"} disabled={!owner} onChange={(e) => setProfile({ ...profile, status: e.target.value })}>
                  <option value="active">在职</option>
                  <option value="inactive">停用</option>
                </select>
              </Field>
              <Field label="岗位">
                <select className="input" value={profile.role ?? "chef"} disabled={!owner} onChange={(e) => setProfile({ ...profile, role: e.target.value })}>
                  <option value="chef">厨师</option>
                  <option value="apprentice">学徒</option>
                  <option value="temp">临时工</option>
                  <option value="logistics">后勤</option>
                </select>
              </Field>
            </div>
            <div>
              <Kicker>区域</Kicker>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {Array.from(new Set([...settings.chefs.area_options, ...areas])).map((a) => (
                  <Chip key={a} small active={areas.includes(a)} disabled={!owner} onClick={() => toggleIn(areas, a, setAreas)}>
                    {a}
                  </Chip>
                ))}
              </div>
            </div>
            <div>
              <Kicker>能力</Kicker>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {Array.from(new Set([...settings.chefs.skill_options, ...skills])).map((a) => (
                  <Chip key={a} small active={skills.includes(a)} disabled={!owner} onClick={() => toggleIn(skills, a, setSkills)}>
                    {a}
                  </Chip>
                ))}
                {owner ? (
                  <Chip
                    small
                    onClick={() => {
                      void askPrompt({ title: "加一项能力", placeholder: "如：法语、烧烤" }).then((v) => {
                        if (v?.trim()) setSkills([...skills, v.trim()])
                      })
                    }}
                  >
                    + 添加
                  </Chip>
                ) : null}
              </div>
            </div>
            <AssetsSection assets={d.assets ?? []} sensitive={sensitive} />
            <Field label="备注">
              <textarea className="input" rows={2} value={profile.notes ?? ""} disabled={!owner} onChange={(e) => setProfile({ ...profile, notes: e.target.value })} />
            </Field>
            {owner ? (
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <button type="button" className="btn btn-secondary" disabled={!!busy} onClick={() => void saveProfile()}>
                  {busy === "profile" ? "保存中…" : "保存修改"}
                </button>
                <button type="button" className="btn btn-ghost btn-sm" style={{ marginLeft: "auto", color: "var(--color-accent-700)" }} disabled={!!busy} onClick={() => void deleteChef()}>
                  {busy === "delete" ? "删除中…" : "删除员工"}
                </button>
              </div>
            ) : null}
          </>
        ) : null}

        {d && tab === "perf" ? (
          <>
            <div className="wb-grid" style={{ gridTemplateColumns: "repeat(4, minmax(0,1fr))" }}>
              <div className="wb-cell">
                <div className="kicker">好评</div>
                <div className="big">{good}</div>
                <div style={{ fontSize: 11, color: "var(--color-neutral-600)" }}>好评率 {perf.length ? `${Math.round((100 * good) / perf.length)}%` : "–"}</div>
              </div>
              <div className="wb-cell">
                <div className="kicker">差评</div>
                <div className="big" style={{ color: bad ? "var(--color-accent-700)" : undefined }}>
                  {bad}
                </div>
              </div>
              <div className="wb-cell">
                <div className="kicker">迟到</div>
                <div className="big" style={{ color: lateN ? "var(--color-accent-700)" : undefined }}>
                  {lateN}
                </div>
                <div style={{ fontSize: 11, color: "var(--color-neutral-600)" }}>迟到率 {perf.length ? `${Math.round((100 * lateN) / perf.length)}%` : "–"}</div>
              </div>
              <div className="wb-cell">
                <div className="kicker">统计场次</div>
                <div className="big">{perf.length}</div>
              </div>
            </div>
            <div>
              <Kicker>逐场记录</Kicker>
              <div style={{ fontSize: 13, borderTop: "2px solid var(--color-divider)" }}>
                {perf.length === 0 ? <div style={{ padding: "12px 0", color: "var(--color-neutral-600)" }}>还没有记录。</div> : null}
                {perf.map((r) => (
                  <div key={r.id} style={{ display: "grid", gridTemplateColumns: "1fr auto auto auto", gap: 10, padding: "8px 0", borderBottom: "1px solid var(--color-line)", alignItems: "start" }}>
                    <div style={{ minWidth: 0 }}>
                      <div className="clamp1">{r.customer_label ?? "—"}</div>
                      <div style={{ fontSize: 11, color: "var(--color-neutral-600)" }}>
                        {md(r.event_date)} {dowZh(r.event_date)} · {r.source === "manual" ? "手动" : r.source}
                      </div>
                      {r.comment ? <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 4 }}>“{r.comment}”</div> : null}
                    </div>
                    <Tag cls={r.review === "good" ? "tag-neutral" : r.review === "bad" ? "tag-accent" : "tag-outline"}>{r.review === "good" ? "好评" : r.review === "bad" ? "差评" : "未评"}</Tag>
                    <span style={{ whiteSpace: "nowrap", fontSize: 12, color: r.late_minutes > 0 ? "var(--color-accent-700)" : "var(--color-neutral-600)" }}>{r.late_minutes > 0 ? `迟到 ${r.late_minutes} 分` : "准时"}</span>
                    {owner ? (
                      <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => void askConfirm({ title: "删掉这条记录", message: "这条评价记录会被删除。", okLabel: "删除", danger: true }).then((ok) => { if (ok) void post(`delperf:${r.id}`, { action: "delete_perf", perfId: r.id }) })}>
                        删
                      </button>
                    ) : (
                      <span />
                    )}
                  </div>
                ))}
              </div>
              <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 8 }}>好评 / 差评来自派对后的客人反馈，迟到按到场时间与开席时间之差；都可手动登记。</div>
              {!perfForm.open ? (
                <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                  <button type="button" className="btn btn-secondary btn-left" onClick={() => setPerfForm({ ...perfForm, open: true, review: "", late: "15" })}>
                    手动登记一次迟到
                  </button>
                  <button type="button" className="btn btn-secondary btn-left" onClick={() => setPerfForm({ ...perfForm, open: true, review: "good", late: "0" })}>
                    补录评价
                  </button>
                </div>
              ) : (
                <div className="notice" style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                    <Field label="日期">
                      <input className="input" type="date" value={perfForm.date} onChange={(e) => setPerfForm({ ...perfForm, date: e.target.value })} />
                    </Field>
                    <Field label="哪一场">
                      <select className="input" value={perfForm.orderId} onChange={(e) => {
                        const s = shifts.find((x) => x.orderId === e.target.value)
                        setPerfForm({ ...perfForm, orderId: e.target.value, customer: s ? `${s.customer ?? ""} · ${(s.address ?? "").split(",").slice(-3, -2)[0]?.trim() ?? ""}` : perfForm.customer, date: s ? s.date : perfForm.date })
                      }}>
                        <option value="">手填</option>
                        {done.slice(0, 30).map((s) => (
                          <option key={s.assignmentId} value={s.orderId}>
                            {md(s.date)} {s.customer}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="客人 / 场次">
                      <input className="input" value={perfForm.customer} onChange={(e) => setPerfForm({ ...perfForm, customer: e.target.value })} />
                    </Field>
                    <Field label="迟到分钟（0 = 准时）">
                      <input className="input" type="number" min={0} value={perfForm.late} onChange={(e) => setPerfForm({ ...perfForm, late: e.target.value })} />
                    </Field>
                  </div>
                  <div style={{ display: "flex", gap: 4 }}>
                    {(["good", "bad", ""] as const).map((v) => (
                      <Chip key={v || "none"} small active={perfForm.review === v} onClick={() => setPerfForm({ ...perfForm, review: v })}>
                        {v === "good" ? "好评" : v === "bad" ? "差评" : "无评价"}
                      </Chip>
                    ))}
                  </div>
                  <input className="input" placeholder="客人原话（可选）" value={perfForm.comment} onChange={(e) => setPerfForm({ ...perfForm, comment: e.target.value })} />
                  <div style={{ display: "flex", gap: 6 }}>
                    <button type="button" className="btn btn-primary btn-sm" disabled={!!busy || !perfForm.date} onClick={() => void addPerf()}>
                      记录
                    </button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPerfForm({ ...perfForm, open: false })}>
                      取消
                    </button>
                  </div>
                </div>
              )}
            </div>
          </>
        ) : null}

        {d && c && tab === "docs" ? (
          <>
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 8 }}>
                <Kicker style={{ margin: 0 }}>资质 · 证件</Kicker>
                <span style={{ fontSize: 12, fontWeight: 600, color: dstate?.level === "ok" ? "var(--color-neutral-600)" : "var(--color-accent-700)" }}>{docState(docs, today).label}</span>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <Field label="Food Handler 卡号">
                  <input className="input" value={docs.food_handler_no ?? ""} disabled={!owner} placeholder="未登记" onChange={(e) => setDocs({ ...docs, food_handler_no: e.target.value })} />
                </Field>
                <Field label="到期日">
                  <input className="input" type="date" value={docs.food_handler_exp ?? ""} disabled={!owner} onChange={(e) => setDocs({ ...docs, food_handler_exp: e.target.value })} />
                </Field>
                <Field label="证件类型">
                  <input className="input" value={docs.id_type ?? ""} disabled={!owner} placeholder="驾照 / 护照" onChange={(e) => setDocs({ ...docs, id_type: e.target.value })} />
                </Field>
                <Field label="证件号后四位 · 到期">
                  <div style={{ display: "flex", gap: 6 }}>
                    <input className="input" value={docs.id_last4 ?? ""} disabled={!owner} maxLength={4} placeholder="后四位" onChange={(e) => setDocs({ ...docs, id_last4: e.target.value })} />
                    <input className="input" type="date" value={docs.id_exp ?? ""} disabled={!owner} onChange={(e) => setDocs({ ...docs, id_exp: e.target.value })} />
                  </div>
                </Field>
              </div>
            </div>
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 8 }}>
                <Kicker style={{ margin: 0 }}>报税 · 1099</Kicker>
                <span style={{ fontSize: 12, fontWeight: 600, color: taxMissing(docs) ? "var(--color-accent-700)" : "var(--color-neutral-600)" }}>{taxMissing(docs) ? "W-9 信息未填全" : "W-9 信息齐全"}</span>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <Field label="税表">
                  <input className="input" value={docs.tax_form ?? ""} disabled={!owner} onChange={(e) => setDocs({ ...docs, tax_form: e.target.value })} />
                </Field>
                <Field label="法定姓名">
                  <input className="input" value={docs.tax_legal_name ?? ""} disabled={!owner} onChange={(e) => setDocs({ ...docs, tax_legal_name: e.target.value })} />
                </Field>
                <Field label="SSN / EIN 后四位（只存后四位）">
                  <input className="input" value={docs.tax_id_last4 ?? ""} disabled={!owner} maxLength={4} placeholder="未填" onChange={(e) => setDocs({ ...docs, tax_id_last4: e.target.value })} />
                </Field>
                <Field label="报税地址" style={{ gridColumn: "1 / -1" }}>
                  <input className="input" value={docs.tax_address ?? ""} disabled={!owner} placeholder="未填" onChange={(e) => setDocs({ ...docs, tax_address: e.target.value })} />
                </Field>
              </div>
            </div>
            <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>证件照片、Food Handler 卡、W-9 原件在"文件"页上传（私有桶，只有后台能打开）。年底 1099 用"结算"页的累计工钱 + 报销。</div>
            {owner ? (
              <button type="button" className="btn btn-secondary" style={{ alignSelf: "flex-start" }} disabled={!!busy} onClick={() => void saveDocs()}>
                {busy === "docs" ? "保存中…" : "保存修改"}
              </button>
            ) : null}
          </>
        ) : null}

        {d && c && tab === "settle" && isLogi && d.logistics ? (
          <LogisticsSettle ledger={d.logistics} settlements={d.settlements ?? []} approvedReimb={approvedReimb} lastSettledAt={c.last_settled_at} owner={owner} busy={!!busy} onToggle={(oid, on) => void markLogistics(oid, on)} onSettle={() => void settleLogistics()} onUnsettle={(sid) => void unsettleLogistics(sid)} onOpenOrder={onOpenOrder} />
        ) : null}
        {d && c && tab === "settle" && !isLogi ? (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
              <Kicker style={{ margin: 0 }}>本期结算 · {BILLING_LABELS[c.billing_cycle] ?? c.billing_cycle}</Kicker>
              <span style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>
                上次结清 {c.last_settled_at ? md(c.last_settled_at) : "—"} · 可结 {openRows.length} 场
                {pendingMethod.length ? <span style={{ color: "var(--color-accent-700)" }}> · 待确认收款 {pendingMethod.length} 场</span> : null}
              </span>
            </div>
            {pendingMethod.length ? (
              <div className="notice" style={{ borderColor: "var(--color-accent)", padding: "10px 12px" }}>
                <Kicker style={{ margin: 0, color: "var(--color-accent-700)" }}>待确认收款 · {pendingMethod.length} 场</Kicker>
                <div style={{ fontSize: 12, color: "var(--color-neutral-700)", margin: "4px 0 8px" }}>派对办完了，但还不知道尾款是师傅收的现金还是客人刷的卡——先说清楚，才算得出这场欠谁。</div>
                {pendingMethod.map((s) => (
                  <div key={s.assignmentId} style={{ padding: "8px 0", borderTop: "1px solid var(--color-line)" }}>
                    <div style={{ fontSize: 13 }}>
                      {/* 点客户名开这单的详情（用户 2026-10-02 定）：判"现金还是刷卡"
                          之前得能看一眼这单到底是什么情况。订单弹窗盖在上面，
                          关掉就回到这一页。 */}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ padding: 0, fontSize: 13, fontWeight: 700, textDecoration: "underline" }}
                        onClick={() => onOpenOrder(s.orderId)}
                        title="看这单的详情"
                      >
                        {s.customer ?? "客户"}
                      </button>{" "}
                      · {md(s.date)} {dowZh(s.date)} · {s.share} 人 · 工钱 {money(s.payCents)}
                      {s.balanceDueCents ? <span style={{ color: "var(--color-neutral-600)" }}> · 应收尾款 {money(s.balanceDueCents)}</span> : null}
                      {s.paySettledAt ? <Tag cls="tag-faint">工钱已提前结</Tag> : null}
                    </div>
                    {owner ? (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 6 }}>
                        {(Object.keys(METHOD_LABELS) as SettleMethod[]).map((m) => (
                          <button key={m} type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => void setMethod(s, m)}>
                            {busy === `m:${s.assignmentId}` ? "…" : METHOD_LABELS[m]}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            <div style={{ fontSize: 13, borderTop: "2px solid var(--color-divider)" }}>
              <div style={{ display: "grid", gridTemplateColumns: SETTLE_COLS, gap: 10, padding: "6px 0", fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--color-neutral-600)", borderBottom: "1px solid var(--color-line)" }}>
                <span>场次</span>
                <span style={{ textAlign: "right" }}>工钱</span>
                <span style={{ textAlign: "right" }}>代收</span>
                <span style={{ textAlign: "right" }}>小费</span>
                <span style={{ textAlign: "right" }}>净额</span>
                <span />
              </div>
              {openRows.length === 0 ? <div style={{ padding: "10px 0", color: "var(--color-neutral-600)" }}>没有可结的场次。</div> : null}
              {[...openRows, ...(showSettled ? settledRecent : [])].map((s) => {
                const rowAdj = s.settledAt ? [] : adjustByOrder.get(s.orderId) ?? []
                const rowNet = shiftNet(s) + rowAdj.reduce((a, f) => a + (f.amount_cents ?? 0), 0)
                return (
                  <div key={s.assignmentId} style={{ display: "grid", gridTemplateColumns: SETTLE_COLS, gap: 10, padding: "7px 0", borderBottom: "1px solid var(--color-line)", alignItems: "center", opacity: s.settledAt ? 0.45 : 1 }}>
                    <div style={{ minWidth: 0 }}>
                      {/* 场次行的客户名也可点 —— 对账时想看哪单就看哪单 */}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm clamp1"
                        style={{ padding: 0, fontSize: 13, textDecoration: "underline", display: "block", textAlign: "left", maxWidth: "100%" }}
                        onClick={() => onOpenOrder(s.orderId)}
                        title="看这单的详情"
                      >
                        {s.customer ?? "客户"}
                      </button>
                      <div style={{ fontSize: 11, color: "var(--color-neutral-600)" }}>
                        {md(s.date)} {dowZh(s.date)} · {s.payFixedCents != null ? `${headsText(s.heads ?? s.guests)} 人 · 一口价` : s.team.filter((t) => !t.fixed).length > 1 ? `${headsText(s.shareHeads ?? s.share)} / ${headsText(s.heads ?? s.guests)} 人 · 与 ${s.team.filter((t) => t.id !== chefId && !t.fixed).map((t) => t.name).join("、")} ${s.split ? `按人头分（${s.split}）` : "平分"}` : `${headsText(s.shareHeads ?? s.share)} 人`}
                        {s.method ? (
                          <button type="button" className="btn btn-ghost btn-sm" style={{ padding: "0 4px", fontSize: 11 }} disabled={!owner || !!busy || !!s.settledAt} onClick={() => void clearMethod(s)} title="点一下改回待确认">
                            · {METHOD_SHORT[s.method]}
                          </button>
                        ) : null}
                        {s.cashTipCents ? <span title="客人当场给的现金小费，师傅自己留着"> · 现金小费 {money(s.cashTipCents)}</span> : null}
                        {s.settledAt ? ` · 已结 ${stamp(s.settledAt).split(",")[0]}` : ""}
                      </div>
                      <div style={{ fontSize: 11, color: "var(--color-neutral-600)", display: "flex", flexWrap: "wrap", gap: 2, alignItems: "center" }}>
                        <span title="人头费：大人整头，收费小孩半头，免费小孩不算">
                          {s.counts.adults}大{s.counts.kids ? `+${s.counts.kids}小×½` : ""}{s.counts.littles ? `+${s.counts.littles}免` : ""}
                        </span>
                        {s.chefRule ? (
                          <span title={`${s.chefRule.label}${s.chefRule.note ? `：${s.chefRule.note}` : ""}（谈价时定在线索上，人头已按它算）`} style={{ color: "var(--color-warning-700, #b45309)" }}>
                            · 特殊规则
                          </span>
                        ) : null}
                        <button type="button" className="btn btn-ghost btn-sm" style={{ padding: "0 4px", fontSize: 11, fontWeight: s.payFixedCents != null ? 700 : undefined }} disabled={!owner || !!busy || !!s.settledAt || !!s.paySettledAt} onClick={() => void promptFixed(s)} title={s.payFixedCents != null ? "点击改金额或取消一口价" : "这场不按人头算，直接给一个数（比如帮手 $200）"}>
                          {s.payFixedCents != null ? `一口价 ${money(s.payFixedCents)}` : "自定义"}
                        </button>
                        {s.payFixedCents != null ? null : (
                        <button type="button" className="btn btn-ghost btn-sm" style={{ padding: "0 4px", fontSize: 11 }} disabled={!owner || !!busy || !!s.settledAt} onClick={() => void toggleTables(s)} title={s.hasTables ? `${tablePayLabel(s)}，点击改成不带` : "点击改成带桌椅"}>
                          · 桌椅 {s.hasTables ? money(s.tablesCents) : "无"}
                        </button>
                        )}
                        <span
                          title={
                            s.miles == null
                              ? "这单地址量不出车程（地址不全？），路费先按 $0"
                              : `基地到客户家 ${s.miles} mi（${s.milesSource === "invoice" ? "发票上的里程" : s.milesSource?.endsWith("_city_fallback") ? "按城市估的车程" : "按地址实量的车程"}）：超过 50 mi 的场整程 × $1/mi，50 及以内 $0`
                          }
                        >
                          · 路费 {s.travelCents ? money(s.travelCents) : s.miles == null ? "?" : "$0"}
                        </span>
                        {s.prepFeeCents ? (
                          <span title="这单的料是后勤备的，扣食材加工费：每个成人 $1；12/5 起的派对，收费小孩每位再扣 $0.5" style={{ color: "var(--color-accent-700)" }}>
                            · 食材加工 −{money(s.prepFeeCents)}
                          </span>
                        ) : null}
                        {rowAdj.map((f) => (
                          <span key={f.id} title={f.title ?? ""} style={{ color: "var(--color-accent-700)", fontWeight: 700 }}>
                            · {(f.amount_cents ?? 0) < 0 ? `扣 −${money(-(f.amount_cents ?? 0))}` : `补 +${money(f.amount_cents ?? 0)}`}：{adjShort(f.title)}
                          </span>
                        ))}
                      </div>
                    </div>
                    <span style={{ textAlign: "right", whiteSpace: "nowrap", color: s.paySettledAt && !s.settledAt ? "var(--color-neutral-500)" : undefined }} title={`人头费 ${money(s.payCents)} + 桌椅 ${money(s.tablesCents)} + 路费 ${money(s.travelCents)}${s.paySettledAt && !s.settledAt ? "；人头费已提前结过" : ""}`}>
                      {s.paySettledAt && !s.settledAt ? <s>{money(s.payCents)}</s> : money(s.payCents + s.tablesCents + s.travelCents)}
                    </span>
                    <button type="button" className="btn btn-ghost btn-sm" style={{ width: "100%", justifyContent: "flex-end", padding: "2px 4px", color: "var(--color-neutral-700)" }} disabled={!owner || !!busy || !!s.settledAt} onClick={() => void promptCash(s)} title="点击改代收金额">
                      {s.cashCents ? money(s.cashCents) : "—"}
                    </button>
                    {s.method === "card" ? (
                      <button type="button" className="btn btn-ghost btn-sm" style={{ width: "100%", justifyContent: "flex-end", padding: "2px 4px", color: "var(--color-neutral-700)" }} disabled={!owner || !!busy || !!s.settledAt} onClick={() => void cardFlow(s)} title="点击重新核对卡上小费">
                        {s.cardTipCents ? money(s.cardTipCents) : "—"}
                      </button>
                    ) : (
                      <span style={{ textAlign: "right", color: "var(--color-neutral-500)" }} title="现金给的小费师傅自己收着，我们不记（2026-09-28 定）">
                        {s.cardTipCents ? money(s.cardTipCents) : "—"}
                      </span>
                    )}
                    <span style={{ textAlign: "right", whiteSpace: "nowrap", fontWeight: 600 }}>
                      <NetSpan n={rowNet} />
                    </span>
                    {owner ? (
                      <button type="button" className="btn btn-ghost btn-sm" style={{ width: "100%", padding: "2px 6px", whiteSpace: "nowrap" }} disabled={!!busy} onClick={() => void (s.settledAt ? unsettle(s) : settleOne(s))}>
                        {s.settledAt ? "撤销" : "结这一场"}
                      </button>
                    ) : (
                      <span />
                    )}
                  </div>
                )
              })}
              {settledRecent.length ? (
                <button type="button" className="btn btn-ghost btn-sm" style={{ margin: "4px 0", color: "var(--color-neutral-600)" }} onClick={() => setShowSettled((v) => !v)}>
                  {showSettled ? "收起已结的场" : `已结的 ${settledRecent.length} 场（最近 60 天，要撤销点这里）▸`}
                </button>
              ) : null}
              <div style={{ display: "flex", justifyContent: "space-between", padding: "7px 0", borderBottom: "1px solid var(--color-line)", color: "var(--color-neutral-700)" }}>
                <span>+ 已批报销（{approvedReimb.length} 张）</span>
                <span>{money(reimbTotal)}</span>
              </div>
              {looseAdjust.map((f) => (
                <div key={f.id} style={{ display: "flex", justifyContent: "space-between", padding: "7px 0", borderBottom: "1px solid var(--color-line)", color: "var(--color-neutral-700)" }}>
                  <span>{(f.amount_cents ?? 0) >= 0 ? "+ 补差" : "− 扣"}：{f.title || "调整"}</span>
                  <span>{(f.amount_cents ?? 0) < 0 ? `−${money(-(f.amount_cents ?? 0))}` : money(f.amount_cents ?? 0)}</span>
                </div>
              ))}
              <div style={{ display: "flex", flexDirection: "column", gap: 2, padding: "10px 0 4px" }}>
                <span style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>
                  人头费 {money(payTotal)} + 桌椅 {money(tablesTotal)} + 路费 {money(travelTotal)} + 报销 {money(reimbTotal)}{adjustTotal ? ` ${adjustTotal < 0 ? "−" : "+"} 补差/扣款 ${money(Math.abs(adjustTotal))}` : ""}{reviewIn ? ` + 好评 ${money(reviewIn)}` : ""} + 小费 {money(tipTotal)} − 代收 {money(cashTotal)}{prepFeeTotal ? ` − 食材加工 ${money(prepFeeTotal)}` : ""}
                </span>
                <strong className="num" style={{ fontSize: 20, whiteSpace: "nowrap", color: net < 0 ? "var(--color-accent-700)" : undefined }}>
                  {net > 0 ? `欠他 ${money(net)}` : net < 0 ? `他欠 ${money(-net)}` : "已结清"}
                </strong>
              </div>
            </div>

            {owner && pendingReviews.length > 0 ? (
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
                <input type="checkbox" checked={withReviews} disabled={!!busy} onChange={(e) => setWithReviews(e.target.checked)} />
                待结好评 {pendingReviews.length} 条（{money(reviewTotal)}）和这次一起结
              </label>
            ) : null}
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {owner ? (
                <button type="button" className="btn btn-secondary btn-left" disabled={!!busy || nothingToSettle} onClick={() => void sendDraft()} title="按现在的数出对账单，短信发给师傅核对；不结账，场次不动">
                  {busy === "draft" || busy === "statement" ? "发送中…" : draft ? "重发对账单" : "发对账单"}
                </button>
              ) : null}
              {owner ? (
                <button type="button" className="btn btn-primary btn-left" disabled={!!busy || nothingToSettle} onClick={() => void settleAll()}>
                  {busy === "settle" ? "结算中…" : net > 0 ? `付给厨师 ${money(net)} 并结清` : net < 0 ? `收到 ${money(-net)} 并结清` : "标记本期已结清"}
                </button>
              ) : null}
            </div>
            {owner && net !== 0 ? <ChangeCalc owe={Math.abs(net)} chefPays={net < 0} value={tendered} onChange={setTendered} /> : null}
            {draft ? (
              <div className="notice" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12.5 }}>
                <span style={{ flex: 1, minWidth: 0 }}>
                  对账单已发 {stamp(draft.created_at)}（{draft.net_cents >= 0 ? `付他 ${money(draft.net_cents)}` : `他交回 ${money(-draft.net_cents)}`}），收到钱再结清
                  {draftStale ? <strong style={{ color: "var(--color-accent-700)" }}> · 之后数字变了，现在是 {net >= 0 ? `付他 ${money(net)}` : `他交回 ${money(-net)}`}，要的话重发</strong> : null}
                </span>
                {draft.token ? (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => copyText(`https://invoice.realhibachi.com/chef/statement/${draft.token}`)}>
                    复制链接
                  </button>
                ) : null}
              </div>
            ) : null}
            {statement && statement.kind !== "reviews" ? (
              <div className="notice" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12.5 }}>
                <span style={{ flex: 1, minWidth: 0 }}>对账单已生成（{statement.net >= 0 ? `付给师傅 ${money(statement.net)}` : `师傅交回 ${money(-statement.net)}`}）</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => copyText(statement.url)}>
                  复制链接
                </button>
                <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => void sendStatement(statement.url, statement.net)}>
                  {busy === "statement" ? "发送中…" : "短信发给师傅"}
                </button>
              </div>
            ) : null}
            <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>
              净额 = 人头费（大人整头 · 收费小孩半头 · 免费幼儿不算）+ 桌椅 $4/人 + 路费（超 50 mi 的场：整程 × $1/mi）+ 报销 + 卡上小费 − 师傅代收的现金；正数我们欠他，<span style={{ color: "var(--color-accent-700)" }}>负数他欠我们</span>。客人当场给的现金小费师傅自己留着，不进净额。结过的工钱冻结，之后改工价不影响历史。好评奖励不走周结——在「好评」页签逐条记，下面每月一键出单。
            </div>

            <div style={{ border: "1px solid var(--color-line)", padding: "10px 12px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span className="kicker" style={{ margin: 0 }}>好评奖励 · 每月一结</span>
                <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  {owner ? (
                    <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => void addReview()}>
                      手动记一条
                    </button>
                  ) : null}
                  {owner ? (
                    <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy || pendingReviews.length === 0} onClick={() => void settleReviews()}>
                      {busy === "settle_reviews" ? "结算中…" : `结好评 ${money(reviewTotal)}`}
                    </button>
                  ) : null}
                </span>
              </div>
              <div style={{ fontSize: 12, color: "var(--color-neutral-600)", margin: "6px 0 4px" }}>提到他名字的评价在「好评」页签一键记过来（无图 $2 · 带图 $3，一条只算一次），攒到月底出一张独立对账单。</div>
              {pendingReviews.length === 0 ? <div style={{ fontSize: 12.5, color: "var(--color-neutral-600)" }}>本期还没有待结的好评。</div> : null}
              {pendingReviews.map((r) => (
                <div key={r.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12, padding: "3px 0" }}>
                  <span className="clamp1">
                    {r.platform === "yelp" ? "Yelp" : r.platform === "google" ? "Google" : "其它"} · {md(r.review_date)} · {r.reviewer ?? "匿名"}
                    {r.has_photo ? " · 带图" : ""}
                    {r.url ? (
                      <a href={r.url} target="_blank" rel="noreferrer" style={{ marginLeft: 6, textDecorationLine: "underline" }}>
                        查看原文
                      </a>
                    ) : null}
                  </span>
                  <span style={{ whiteSpace: "nowrap" }}>
                    +{money(r.cents)}
                    {owner ? (
                      <button type="button" className="btn btn-ghost btn-sm" style={{ padding: "0 4px", fontSize: 11 }} disabled={!!busy} onClick={() => void deleteReview(r.id)}>
                        删
                      </button>
                    ) : null}
                  </span>
                </div>
              ))}
              {statement?.kind === "reviews" ? (
                <div className="notice" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12.5, marginTop: 6 }}>
                  <span style={{ flex: 1, minWidth: 0 }}>好评对账单已生成（付给师傅 {money(statement.net)}）</span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => copyText(statement.url)}>
                    复制链接
                  </button>
                  <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => void sendStatement(statement.url, statement.net, "reviews")}>
                    {busy === "statement" ? "发送中…" : "短信发给师傅"}
                  </button>
                </div>
              ) : null}
            </div>

            {notYetHeld.length ? (
              <div style={{ borderTop: "2px solid var(--color-divider)", paddingTop: 10 }}>
                <Kicker style={{ margin: 0 }}>还没办的场次（{notYetHeld.length}）</Kicker>
                <div style={{ fontSize: 12, color: "var(--color-neutral-600)", margin: "4px 0 6px" }}>还没办也还没确认的场。周六结账时明天还有一台的话，点“提前结算”按代收现金并入本期，和其它场一起结清互抵。</div>
                {notYetHeld.map((s) => (
                  <div key={s.assignmentId} style={{ display: "flex", gap: 10, alignItems: "center", padding: "6px 0", borderBottom: "1px solid var(--color-line)", fontSize: 13 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="clamp1">{s.customer ?? "客户"}</div>
                      <div style={{ fontSize: 11, color: "var(--color-neutral-600)" }}>
                        {md(s.date)} {dowZh(s.date)} · {s.share} 人 · 工钱 {money(s.payCents)}
                      </div>
                    </div>
                    {s.paySettledAt ? (
                      <Tag cls="tag-faint">工钱已结 {stamp(s.paySettledAt).split(",")[0]}</Tag>
                    ) : owner ? (
                      <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => void settleAhead(s)}>
                        {busy === `prepay:${s.assignmentId}` || busy === `m:${s.assignmentId}` ? "结算中…" : "提前结算"}
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 8, borderTop: "2px solid var(--color-divider)", paddingTop: 12 }}>
              <Kicker style={{ margin: 0 }}>
                收入 · 已办 {done.length} 场 · 今年工钱 {money(ytdPay)}
              </Kicker>
              <div style={{ display: "flex" }}>
                <Chip small active={settleView === "week"} onClick={() => setSettleView("week")}>
                  按周
                </Chip>
                <Chip small active={settleView === "month"} onClick={() => setSettleView("month")} style={{ marginLeft: -1 }}>
                  按月
                </Chip>
              </div>
            </div>
            <div style={{ fontSize: 13, borderTop: "2px solid var(--color-divider)" }}>
              <div style={{ display: "grid", gridTemplateColumns: "120px 1fr auto auto auto", gap: 10, padding: "6px 0", fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--color-neutral-600)", borderBottom: "1px solid var(--color-line)" }}>
                <span>期间</span>
                <span>场次 · 人数</span>
                <span style={{ textAlign: "right" }}>工钱</span>
                <span style={{ textAlign: "right" }}>代收</span>
                <span style={{ textAlign: "right" }}>净额</span>
              </div>
              {income.map((p) => (
                <div key={p.k} style={{ display: "grid", gridTemplateColumns: "120px 1fr auto auto auto", gap: 10, padding: "7px 0", borderBottom: "1px solid var(--color-line)", alignItems: "center" }}>
                  <div>
                    <div style={{ fontWeight: 600, whiteSpace: "nowrap" }}>{p.label}</div>
                    <div style={{ fontSize: 11, color: "var(--color-neutral-600)" }}>{p.sub}</div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <div style={{ height: 10, background: "var(--color-neutral-300)", width: p.w, flex: "none", maxWidth: "60%" }} />
                    <span style={{ fontSize: 12, color: "var(--color-neutral-700)", whiteSpace: "nowrap" }}>
                      {p.shifts} 场 · {headsText(Math.round(p.guests * 10) / 10)} 人
                    </span>
                  </div>
                  <span style={{ textAlign: "right", whiteSpace: "nowrap", fontWeight: 600 }}>{money(p.pay)}</span>
                  <span style={{ textAlign: "right", whiteSpace: "nowrap", color: "var(--color-neutral-700)" }}>{p.cash ? money(p.cash) : "—"}</span>
                  <span style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                    <NetSpan n={p.pay - p.cash} />
                  </span>
                </div>
              ))}
            </div>
            {(d.settlements ?? []).length ? (
              <details>
                <summary>结算记录（{d.settlements.length}）</summary>
                <div style={{ fontSize: 12.5, marginTop: 6 }}>
                  {d.settlements.map((s) => (
                    <div key={s.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "5px 0", borderBottom: "1px solid var(--color-line)" }}>
                      <span>
                        {stamp(s.created_at)} · {s.shifts === 0 && (s.review_cents ?? 0) > 0 ? "好评月结" : `${s.shifts} 场`}{s.period_start ? ` · ${md(s.period_start)}–${s.period_end ? md(s.period_end) : ""}` : ""} · {s.method ?? "—"}
                      </span>
                      <span style={{ whiteSpace: "nowrap" }}>
                        <NetSpan n={s.net_cents} />
                        {s.token ? (
                          <>
                            <button type="button" className="btn btn-ghost btn-sm" style={{ padding: "0 4px", fontSize: 11 }} onClick={() => window.open(`https://invoice.realhibachi.com/chef/statement/${s.token}`, "_blank", "noopener")}>
                              对账单
                            </button>
                            <button type="button" className="btn btn-ghost btn-sm" style={{ padding: "0 4px", fontSize: 11 }} disabled={!!busy} onClick={() => void sendStatement(`https://invoice.realhibachi.com/chef/statement/${s.token}`, s.net_cents, s.shifts === 0 && (s.review_cents ?? 0) > 0 ? "reviews" : undefined)}>
                              发短信
                            </button>
                            {owner && s.shifts === 0 && (s.review_cents ?? 0) > 0 ? (
                              <button type="button" className="btn btn-ghost btn-sm" style={{ padding: "0 4px", fontSize: 11 }} disabled={!!busy} onClick={() => void unsettleReviewStatement(s.id)}>
                                撤销
                              </button>
                            ) : null}
                          </>
                        ) : null}
                      </span>
                    </div>
                  ))}
                </div>
              </details>
            ) : null}
          </>
        ) : null}

        {d && tab === "files" ? (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <Kicker style={{ margin: 0 }}>上传的文件</Kicker>
              <div style={{ display: "flex" }}>
                {(["all", "receipt", "photo", "video", "food_card", "id_doc", "w9"] as const).filter((k) => sensitive || k === "all" || k === "photo" || k === "video").map((k) => (
                  <Chip key={k} small active={fileFilter === k} onClick={() => setFileFilter(k)} style={{ marginLeft: -1 }}>
                    {k === "all" ? "全部" : FILE_KIND_LABELS[k]}
                  </Chip>
                ))}
              </div>
            </div>
            {files.length === 0 ? <div style={{ fontSize: 13, color: "var(--color-neutral-600)" }}>还没有上传。厨师在师傅端上传后会出现在这里，也可以在下面代传。</div> : null}
            <div style={{ display: "flex", flexDirection: "column", borderTop: "2px solid var(--color-divider)" }}>
              {files.map((f) => (
                <div key={f.id} style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 10, alignItems: "center", padding: "8px 0", borderBottom: "1px solid var(--color-line)", fontSize: 13 }}>
                  <Tag cls="tag-neutral">{FILE_KIND_LABELS[f.kind]}</Tag>
                  <div style={{ minWidth: 0 }}>
                    <div className="clamp1">{f.title ?? "（无标题）"}</div>
                    <div style={{ fontSize: 11, color: "var(--color-neutral-600)" }}>
                      {stamp(f.created_at)} <span style={{ color: f.status === "pending" ? "var(--color-accent-700)" : "var(--color-neutral-600)" }}>{FILE_STATUS_LABELS[f.status]}</span>
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}>
                    {f.amount_cents != null ? <strong>{money(f.amount_cents)}</strong> : null}
                    {owner && f.status === "pending" ? (
                      <>
                        <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => void post(`ok:${f.id}`, { action: "approve_receipt", file_id: f.id }, "已批准，下次结算一起付")}>
                          批准报销
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => void post(`no:${f.id}`, { action: "reject_receipt", file_id: f.id })}>
                          拒
                        </button>
                      </>
                    ) : null}
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => void viewFile(f)}>
                      查看
                    </button>
                    {owner && f.status !== "paid" ? (
                      <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => void askConfirm({ title: "删掉这个文件", message: `「${f.title || FILE_KIND_LABELS[f.kind] || "文件"}」会从素材库和存储里删除。`, okLabel: "删除", danger: true }).then((ok) => { if (ok) void post(`del:${f.id}`, { action: "delete_file", file_id: f.id }) })}>
                        删
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
{sensitive ? (
            <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>
              待报销合计 <strong style={{ color: "var(--color-accent-700)" }}>{money(pendingReceipts.reduce((a, f) => a + (f.amount_cents ?? 0), 0))}</strong>（{pendingReceipts.length} 张）· 已批未结 {money(reimbTotal)}
            </div>
) : null}
            <div className="notice" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="kicker">代传一个文件（8 MB 以内）</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
                <select className="input" value={uploadKind} onChange={(e) => setUploadKind(e.target.value as ChefFile["kind"])}>
                  {(Object.keys(FILE_KIND_LABELS) as ChefFile["kind"][]).filter((k) => sensitive || k === "photo" || k === "video" || k === "other").map((k) => (
                    <option key={k} value={k}>
                      {FILE_KIND_LABELS[k]}
                    </option>
                  ))}
                </select>
                <input className="input" placeholder="标题（如 Costco 食材 9/19）" value={uploadTitle} onChange={(e) => setUploadTitle(e.target.value)} />
                {uploadKind === "receipt" ? <input className="input" type="number" step="0.01" placeholder="金额 $" value={uploadAmount} onChange={(e) => setUploadAmount(e.target.value)} /> : <span />}
              </div>
              <input ref={fileRef} type="file" accept="image/*,video/*,application/pdf" style={{ fontSize: 13 }} disabled={!!busy} onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0]).then(() => { if (fileRef.current) fileRef.current.value = "" })} />
              {busy === "upload" ? <span style={{ fontSize: 12 }}>上传中…</span> : null}
            </div>
          </>
        ) : null}
      </div>
    </Dialog>
  )
}

/**
 * 公司资产 · 只读。登记走 agent（"Blu 领走一套工服" 这样说一句就行），
 * 工作台不放表单——用户 2026-09-22 定的，和采购录入一个路子。
 */
function AssetsSection({ assets, sensitive }: { assets: AssetRow[]; sensitive: boolean }) {
  const byItem = (x: AssetRow, y: AssetRow) => (y.issued_on || "").localeCompare(x.issued_on || "") || assetRank(x.item_key) - assetRank(y.item_key)
  const out = assets.filter((a) => !a.returned_on).sort(byItem)
  const back = assets.filter((a) => a.returned_on).sort(byItem)
  const costCents = out.reduce((n, a) => n + (a.unit_cost_cents ?? 0) * a.qty, 0)
  return (
    <div>
      <Kicker>公司资产（工服 · 装备）</Kicker>
      {assets.length === 0 ? (
        <div style={{ fontSize: 12.5, color: "var(--color-neutral-600)", paddingTop: 6 }}>还没登记。发了什么直接告诉 agent，它写进来。</div>
      ) : (
        <>
          {out.map((a) => (
            <div key={a.id} style={{ display: "flex", gap: 10, alignItems: "baseline", padding: "6px 0", borderBottom: "1px solid var(--color-line)" }}>
              <span style={{ flex: 1, minWidth: 0 }}>
                {a.label}
                {a.qty > 1 ? <strong> ×{a.qty}</strong> : null}
                {a.size ? <span style={{ color: "var(--color-neutral-600)" }}> · {a.size}</span> : null}
                {a.note ? <span style={{ color: "var(--color-neutral-600)" }}> · {a.note}</span> : null}
              </span>
              <span style={{ whiteSpace: "nowrap", fontSize: 12.5, color: "var(--color-neutral-600)" }}>{md(a.issued_on)} 领</span>
            </div>
          ))}
          {back.map((a) => (
            <div key={a.id} style={{ display: "flex", gap: 10, alignItems: "baseline", padding: "6px 0", borderBottom: "1px solid var(--color-line)", opacity: 0.55 }}>
              <span style={{ flex: 1, minWidth: 0, textDecoration: "line-through" }}>
                {a.label}
                {a.qty > 1 ? ` ×${a.qty}` : ""}
              </span>
              <span style={{ whiteSpace: "nowrap", fontSize: 12.5, color: "var(--color-neutral-600)" }}>
                {md(a.returned_on!)} 已还{a.condition ? ` · ${a.condition}` : ""}
              </span>
            </div>
          ))}
          <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 6 }}>
            在他手上 {out.reduce((n, a) => n + a.qty, 0)} 件
            {sensitive && costCents > 0 ? ` · 采购成本合计 ${money(costCents)}` : ""}
            {back.length ? ` · 已还 ${back.length} 项` : ""}
          </div>
        </>
      )}
    </div>
  )
}

/**
 * 找零：交钱的一方递过来多少，另一方找回多少。chefPays = 师傅交钱给我们（他欠），
 * 否则是我们付给师傅。金额都是分。只在页面上算，不存、不进结算。
 */
function ChangeCalc({ owe, chefPays, value, onChange }: { owe: number; chefPays: boolean; value: string; onChange: (v: string) => void }) {
  const given = Math.round(Number(value.replace(/[$,\s]/g, "")) * 100)
  const ok = value.trim() !== "" && Number.isFinite(given) && given > 0
  const diff = ok ? given - owe : 0
  // 凑整的几个数，点一下填进去。
  const quick = Array.from(new Set([Math.ceil(owe / 2000) * 2000, Math.ceil(owe / 5000) * 5000, Math.ceil(owe / 10000) * 10000])).slice(0, 3)
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 13 }}>
      <span>{chefPays ? "他给了" : "我给他"}</span>
      <span style={{ display: "inline-flex", alignItems: "center", border: "1px solid var(--color-line)", padding: "2px 6px" }}>
        $
        <input inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} placeholder={(owe / 100).toFixed(2)} aria-label="递过来的钱" style={{ width: 84, border: 0, outline: "none", font: "inherit", background: "transparent" }} />
      </span>
      {quick.map((c) => (
        <button key={c} type="button" className="btn btn-ghost btn-sm" onClick={() => onChange(String(c / 100))}>
          ${(c / 100).toFixed(0)}
        </button>
      ))}
      {ok ? (
        <strong className="num" style={{ fontSize: 15, color: diff < 0 ? "var(--color-accent-700)" : undefined }}>
          {diff > 0 ? `${chefPays ? "找他" : "他找你"} $${(diff / 100).toFixed(2)}` : diff < 0 ? `还差 $${(-diff / 100).toFixed(2)}` : "正好，不用找"}
        </strong>
      ) : null}
    </div>
  )
}
