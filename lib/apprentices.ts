// 学徒占位（老板 2026-12-18）：「我会让blu带一个学徒，这个学徒用来占位好了，可以自定义添加，然后不算工钱，
// 这个让师傅自己私底下协调 系统只和师傅结算，然后学徒也可以不统计到系统里 只是一个占位」。
//
// 师傅自己带去的人，员工表里没有：只写个名字（不填就叫「学徒」）和跟哪位师傅。存在
// orders.dispatch_plan.apprentices（jsonb，不用加列），和外包标记（lib/outsourced.ts）一个放法：
// lib/dispatch-plan.ts（和发票仓库镜像）的 normalizeDispatchPlan 只认它自己那几个键，读不到这个键，
// 所以派几位师傅、几台灶、按人头的规则都不受影响。不进 order_staff_assignments，所以工钱、人头、
// 结算、刷卡小费、份额页每周人数、改单短信一律碰不到它——系统照旧只和师傅结。
//
// 看得到的地方：份额页拖单板那一格（「+学徒」，拿起单子能加能删）、订单弹窗的派工计划（老板能加能删）、
// 日地图、客服台核单（desk order show / order review）。备料单不印，也不通知任何人：师傅自己知道带了谁。
// 整份重写 dispatch_plan 的地方（set_dispatch_plan、promise capture、scripts/backfill-dispatch-plan.ts）
// 用 keepApprentices 把它带过去；标外包时和派的人一起拿掉。
//
// 这个文件浏览器和服务器都用（拖单板、派工面板、日地图接口），不能 import 任何 node 模块。

export type Apprentice = {
  /** 叫什么：自己填的，不填就是「学徒」。 */
  name: string
  /** 跟哪位师傅（staff_members.id）；null = 没说跟谁。 */
  with: string | null
  /** 加上的时间（ISO）。 */
  at: string | null
  /** 谁加的："workbench:<alias>"。 */
  by: string | null
}

/**
 * 学徒顶一个师傅位（老板 2026-12-24：「带了学徒 就不需要一定要个师傅了」「steven 带两台灶 然后带个学徒」）：
 * 师傅多带一台灶，学徒站那台。至少得有一位师傅在，学徒才算数。
 */
export function apprenticeSeats(apprentices: readonly unknown[] | undefined, chefsOn: number): number {
  return chefsOn > 0 ? (apprentices?.length ?? 0) : 0
}

export const APPRENTICE_DEFAULT_NAME = "学徒"
/** 一单最多挂几个（和 MAX_CHEFS 一样多）。 */
export const MAX_APPRENTICES = 6
/** 名字最多几个字。 */
export const APPRENTICE_NAME_MAX = 20

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const asRecord = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null)

/** A staff id as stored on an apprentice: a uuid, else null. */
export const apprenticeWith = (v: unknown): string | null => (typeof v === "string" && UUID_RE.test(v.trim()) ? v.trim().toLowerCase() : null)

/** A typed name as stored: one line, trimmed, at most APPRENTICE_NAME_MAX characters; "学徒" when nothing is left. */
export function apprenticeName(v: unknown): string {
  const flat = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim() : ""
  return Array.from(flat).slice(0, APPRENTICE_NAME_MAX).join("").trim() || APPRENTICE_DEFAULT_NAME
}

function readOne(raw: unknown): Apprentice | null {
  const r = asRecord(raw)
  if (!r) return null
  return { name: apprenticeName(r.name), with: apprenticeWith(r.with), at: text(r.at, 40), by: text(r.by, 80) }
}

/** The apprentices on a stored dispatch_plan, in the order they were added. None when the plan has none or the key is garbage. */
export function apprenticesOf(dispatchPlan: unknown): Apprentice[] {
  const raw = asRecord(dispatchPlan)?.apprentices
  if (!Array.isArray(raw)) return []
  return raw
    .map(readOne)
    .filter((a): a is Apprentice => a !== null)
    .slice(0, MAX_APPRENTICES)
}

/**
 * The dispatch_plan to store with this list of apprentices (an empty list takes the key off). Every other
 * key stays as it was; null when nothing is left. A plan that holds only apprentices is no plan to
 * lib/dispatch-plan.ts (no chefs), so the party still goes by the headcount rule.
 */
export function withApprentices(dispatchPlan: unknown, list: Apprentice[]): Record<string, unknown> | null {
  const next: Record<string, unknown> = { ...(asRecord(dispatchPlan) ?? {}) }
  delete next.apprentices
  const clean = list.slice(0, MAX_APPRENTICES).map((a) => ({ name: apprenticeName(a.name), with: apprenticeWith(a.with), at: text(a.at, 40), by: text(a.by, 80) }))
  if (clean.length) next.apprentices = clean
  return Object.keys(next).length ? next : null
}

/**
 * For a writer that rebuilds dispatch_plan from scratch (set_dispatch_plan, promise capture, the backfill):
 * the plan it is about to write, with the apprentices that were on the stored one carried over as stored.
 * Without this, changing the chef count or a promise texted to the customer would quietly drop them.
 */
export function keepApprentices<T extends object>(previous: unknown, next: T): T {
  const raw = asRecord(previous)?.apprentices
  if (!Array.isArray(raw) || raw.length === 0) return next
  return { ...next, apprentices: raw }
}

/** The ones whose chef is no longer cooking this party: they still go, but somebody has to look. */
export function strandedApprentices(list: Apprentice[], cookIds: string[]): Apprentice[] {
  const cooks = new Set(cookIds.map((id) => id.toLowerCase()))
  return list.filter((a) => a.with !== null && !cooks.has(a.with))
}

export type CellApprentice = Apprentice & {
  /** Where it sits in the order's list (what an edit removes by). */
  index: number
  /** Follows a chef who is no longer cooking this party. */
  stranded: boolean
}

/**
 * The apprentices to show in one cell of the drag board: chef = the row's chef, null = the unassigned row.
 * A chef's cell shows the ones following that chef; the order's first chef also gets the ones following nobody
 * and the stranded ones (shown with a warning, never dropped on their own). An order nobody cooks yet shows them
 * all on its unassigned card. Every apprentice shows up exactly once per order.
 */
export function apprenticesInCell(list: Apprentice[], chefIds: string[], chef: string | null): CellApprentice[] {
  if (!list.length) return []
  const cooks = chefIds.map((id) => id.toLowerCase())
  const all = list.map((a, index) => ({ ...a, index, stranded: a.with !== null && !cooks.includes(a.with) }))
  if (chef === null) return cooks.length ? [] : all
  const me = chef.toLowerCase()
  if (!cooks.includes(me)) return []
  const first = cooks[0] === me
  return all.filter((a) => a.with === me || (first && (a.with === null || a.stranded)))
}

/** "学徒（跟 Blu）" / "小王" for one line of text. nameOf turns a staff id into a display name. */
export function apprenticeLabel(a: Apprentice, nameOf?: (id: string) => string | null | undefined): string {
  if (!a.with) return a.name
  const chef = nameOf?.(a.with)
  return chef ? `${a.name}（跟 ${chef}）` : a.name
}

/**
 * The list an edit asks for, as it will be stored. Entries already on the order keep when and by whom they
 * were added (matched by name and chef, one for one); new ones get `at` / `by`. Over MAX_APPRENTICES: null.
 */
export function nextApprentices(current: Apprentice[], wanted: unknown, at: string, by: string): Apprentice[] | null {
  if (!Array.isArray(wanted) || wanted.length > MAX_APPRENTICES) return null
  const pool = [...current]
  return wanted.map((raw) => {
    const r = asRecord(raw) ?? {}
    const name = apprenticeName(r.name)
    const withId = apprenticeWith(r.with)
    const i = pool.findIndex((a) => a.name === name && a.with === withId)
    if (i >= 0) return pool.splice(i, 1)[0]
    return { name, with: withId, at, by }
  })
}
