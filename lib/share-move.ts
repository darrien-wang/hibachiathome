// 份额页拖单（老板 2026-11-14）：把一单从一位师傅拖给另一位，用来调每周的人数份额。
// 这里是纯函数：拖下去之前先算能不能放、会顶掉谁、有什么要提醒的。写库在页面里走
// /api/admin/chefs assign（quiet，先不通知），最后统一点"通知改动"。
//
// 接不接得上和日历地图同一个算法（lib/dispatch.ts chainLinks）：占用 90–120 分、
// 车程、提前 10 分到、迟到顺着链往下传；两台有一台带桌椅多留 30 分。
// 拖满的话迟到超过"极限"（设置里 late_limit，默认 60 分）就算接不上。

import { chainLinks, TABLES_EXTRA_MINUTES, type DispatchParams } from "@/lib/dispatch"
import { apprenticeSeats, type Apprentice } from "@/lib/apprentices"

export type BoardStop = {
  id: string
  name: string
  address: string
  time: string
  startMin: number
  /** 折算人数（小孩 0.5）。 */
  guests: number
  /** 真实人数（大人 + 小孩）：按人头分时填的口径。旧数据没有。 */
  people?: number
  /** "40 大 5 小"。 */
  headsNote?: string
  tables: boolean
  /** 桌椅留到最后回来收（排班按没桌椅算，tables 已经是 false）。 */
  tablesLater?: boolean
  plan: { chefs: number }
  difficulty: { score: number } | null
  requestedChefId?: string | null
  chefIds: string[]
  helperIds?: string[]
  /** 排班上悄悄改过、还欠的通知（day-map 接口现算）。 */
  pending?: { add: string[]; remove: string[] }
  /** 每位师傅备料单到哪一步（day-map 接口现算，lib/chef-notify sheetStates）：不在里面 = 没发；整项没有 = 派对已开始，不标。 */
  sheet?: Record<string, "seen" | "sent" | "stale">
  /**
   * 派工上记了和平分不一样的人头（老板 2026-12-15 Steven / Sisi 26 / 15，lib/guest-share.ts）：
   * 师傅 id → 占几成（0–1）。平分的单没有这一项。
   */
  shares?: Record<string, number>
  /** 学徒占位（老板 2026-12-18，lib/apprentices.ts）：只显示，不进人头、份额、接不接得上。 */
  apprentices?: Apprentice[]
}

export type BoardParams = { busyMin: number; busyMax: number; arriveEarly: number; lateOk: number; lateLimit: number }

export type BoardDay = {
  date: string
  stops: BoardStop[]
  /** drive[i][j]：第 i 场开到第 j 场几分钟，按 stops 的顺序；定位不到是 null。 */
  drive: Array<Array<number | null>>
  params: BoardParams
  /** 这天接口给的员工名单（day-map chefs），用来认出挂在单上的不可派的人。 */
  chefs?: BoardChef[]
}

/**
 * 不可派的人（停用、离职、后勤）挂着的位置算空位（老板 2026-12-13「gary 这一单应该还有未派 为啥不见了」：
 * Lilibeth 12/16 要两位师傅，另一位是 12/09 离职的 Emliy，她那行收起来了，看起来像没缺人）。
 * 这种位置在未派里出来，标"替 谁"；从未派拖给谁，就把那位不可派的人换下来。名单里没有的 id 当可派。
 */
export function offHolders(day: BoardDay, s: BoardStop): string[] {
  const off = new Set((day.chefs ?? []).filter((c) => !(c.active && c.canHelp)).map((c) => c.id))
  return s.chefIds.filter((id) => off.has(id))
}
/** 这单还缺几位（不可派的人占的位置算缺）。 */
export function shortOf(day: BoardDay, s: BoardStop): number {
  const on = s.chefIds.length - offHolders(day, s).length
  return Math.max(1, s.plan.chefs) - on - apprenticeSeats(s.apprentices, on)
}

/** from / to 是师傅 id；null = 未派那一行。 */
export type Move = { orderId: string; from: string | null; to: string | null }

export type MoveCheck = {
  /** 放不了的原因；null = 能放。 */
  block: string | null
  /** 目标师傅当天接不上、得让出来的单（按开场时间）。 */
  clashes: string[]
  /** 让出 clashes 之后，目标师傅那天拖满最晚迟到几分钟（负数 = 早到）；一台都没有接是 null。 */
  worstLate: number | null
  warnings: string[]
  /** 冲突的单能不能换给原来那位（拖出来的那位师傅），不能的话为什么。 */
  swap: { ok: boolean; reason: string | null } | null
}

/** 新手（老板派单规则 D-1030-04）：难度 3 分以上派给他们要提醒。 */
export const NOVICE_NAMES = ["John", "Eason", "易非"]
const SAN_DIEGO = /san diego|chula vista|oceanside|carlsbad|escondido|la jolla|el cajon|santee|poway|vista,|encinitas|\b9(19|20|21)\d\d\b/i

const paramsOf = (p: BoardParams): DispatchParams => ({ busyMinMinutes: p.busyMin, busyMaxMinutes: p.busyMax, arriveEarlyMinutes: p.arriveEarly })

/** 这些单让一个人按开场先后跑：每段衔接拖满迟到多少，最坏的一段，有没有车程不知道的。 */
export function chainOf(day: BoardDay, orderIds: string[]) {
  const idx = orderIds.map((id) => day.stops.findIndex((s) => s.id === id)).filter((i) => i >= 0)
  idx.sort((a, b) => day.stops[a].startMin - day.stops[b].startMin || a - b)
  const starts = day.stops.map((s) => s.startMin)
  const extra = (a: number, b: number) => (day.stops[a].tables || day.stops[b].tables ? TABLES_EXTRA_MINUTES : 0)
  const links = chainLinks(idx, starts, day.drive, paramsOf(day.params), day.params.lateOk, extra)
  const unknownDrive = links.some((l) => day.drive[l.from]?.[l.to] == null)
  const worst = links.length ? Math.max(...links.map((l) => l.worstLate)) : null
  return {
    links: links.map((l) => ({ fromId: day.stops[l.from].id, toId: day.stops[l.to].id, worstLate: l.worstLate })),
    worst,
    unknownDrive,
  }
}

/** 这位师傅这天手上的单（只算师傅，不算帮手）。 */
export const ordersOf = (day: BoardDay, chefId: string) => day.stops.filter((s) => s.chefIds.includes(chefId)).map((s) => s.id)

/**
 * 加进 add 之后，keep 里得让出哪几单这位师傅才接得上。每次拿掉卡住的那一段里不是 add 的那一单，
 * 直到整条链拖满迟到都不超过极限。add 自己永远不拿掉。
 */
export function clashesFor(day: BoardDay, keep: string[], add: string[]): string[] {
  const out: string[] = []
  let rest = keep.filter((id) => !add.includes(id))
  for (let guard = 0; guard < 20; guard++) {
    const c = chainOf(day, [...rest, ...add])
    const bad = c.links.find((l) => l.worstLate > day.params.lateLimit)
    if (!bad) break
    const victim = add.includes(bad.fromId) ? bad.toId : bad.fromId
    if (add.includes(victim)) break
    out.push(victim)
    rest = rest.filter((id) => id !== victim)
  }
  const byStart = (id: string) => day.stops.find((s) => s.id === id)?.startMin ?? 0
  return out.sort((a, b) => byStart(a) - byStart(b))
}

export function checkMove(day: BoardDay, m: Move, ctx: { nameOf: (id: string) => string; activeIds: Set<string>; started: (s: BoardStop) => boolean; today: string }): MoveCheck {
  const none: MoveCheck = { block: null, clashes: [], worstLate: null, warnings: [], swap: null }
  const stop = day.stops.find((s) => s.id === m.orderId)
  if (!stop) return { ...none, block: "这一天找不到这单" }
  if (m.from === m.to) return { ...none, block: "没有变" }
  if (m.from === null && m.to === null) return { ...none, block: "没有变" }
  if (ctx.started(stop)) return { ...none, block: "派对已经开始或者做完了，不能再换人" }
  if (m.from !== null && !stop.chefIds.includes(m.from)) return { ...none, block: `${ctx.nameOf(m.from)} 已经不在这单上了，刷新一下` }
  if (m.to !== null && stop.chefIds.includes(m.to)) return { ...none, block: `${ctx.nameOf(m.to)} 已经在这单上了` }
  if (m.to !== null && !ctx.activeIds.has(m.to)) return { ...none, block: `${ctx.nameOf(m.to)} 现在不在可派名单里` }
  if (m.from === null && shortOf(day, stop) <= 0) return { ...none, block: "这单师傅已经派够了" }

  const warnings: string[] = []
  let clashes: string[] = []
  let worstLate: number | null = null
  let swap: MoveCheck["swap"] = null

  if (m.to !== null) {
    const toName = ctx.nameOf(m.to)
    clashes = clashesFor(day, ordersOf(day, m.to), [m.orderId])
    const after = chainOf(day, [...ordersOf(day, m.to).filter((id) => !clashes.includes(id)), m.orderId])
    worstLate = after.worst
    if (after.unknownDrive) warnings.push("有一场地址没定位到，那段车程按 0 分钟算，实际可能更紧")
    if (worstLate !== null && worstLate > day.params.lateOk) warnings.push(`${toName} 这天拖满的话会迟到 ${worstLate} 分（超过 ${day.params.lateOk} 分，按规矩要给客人补偿）`)
    else if (worstLate !== null && worstLate > 0) warnings.push(`${toName} 这天拖满的话会迟到 ${worstLate} 分`)

    if (NOVICE_NAMES.includes(toName) && (stop.difficulty?.score ?? 0) >= 3) warnings.push(`难 ${stop.difficulty!.score} 的场派给新手 ${toName}`)
    if (toName === "John" && SAN_DIEGO.test(stop.address)) warnings.push("John 不去圣地亚哥")
    if (toName === "Eason" && stop.guests > 15) warnings.push(`Eason 只接 15 人以下（这场 ${stop.guests} 人）`)
    if (toName === "易非") warnings.push("易非只当帮手")
    if ((stop.helperIds ?? []).includes(m.to)) warnings.push(`${toName} 原来是这单的帮手，会改成师傅`)

    // 冲突的单换给拖出来的那位：他少了这单，再接这几单接不接得上。
    if (clashes.length) {
      if (m.from === null) swap = { ok: false, reason: "从未派拖过来的，没有人可以换" }
      else {
        const fromKeep = ordersOf(day, m.from).filter((id) => id !== m.orderId)
        const already = clashes.filter((id) => day.stops.find((s) => s.id === id)?.chefIds.includes(m.from!))
        if (already.length) swap = { ok: false, reason: `${ctx.nameOf(m.from)} 已经在那单上了` }
        else {
          const back = clashesFor(day, fromKeep, clashes)
          swap = back.length ? { ok: false, reason: `换过去 ${ctx.nameOf(m.from)} 也接不上` } : { ok: true, reason: null }
        }
      }
    }
  }

  if (m.from !== null && stop.requestedChefId && stop.requestedChefId === m.from) warnings.push(`客人点名要 ${ctx.nameOf(m.from)}`)
  if (m.to === null) {
    const left = stop.chefIds.length - 1
    const need = Math.max(1, stop.plan.chefs)
    warnings.push(left <= 0 ? "拿掉后这单没有师傅了" : `这单要 ${need} 位师傅，拿掉后剩 ${left} 位`)
  }
  if (day.date === ctx.today) warnings.push("今天的单，原来的师傅可能已经在备料了")
  return { block: null, clashes, worstLate, warnings, swap }
}

/**
 * 真要写进订单的名单：被拖的那单 from 换成 to；冲突的单按选择换给 from（swap）或者拿掉 to（unassign）。
 * 返回每单的新师傅名单（不含帮手）。
 */
export function teamsAfter(day: BoardDay, m: Move, clashes: string[], resolve: "swap" | "unassign"): Array<{ orderId: string; team: string[] }> {
  return teamsAfterGroup(day, { orderIds: [m.orderId], from: m.from, to: m.to }, clashes, resolve)
}

// ---- 连台整组拖（老板 2026-11-26「连台是组合一起拖动」）：一位师傅这天手上的几台、或者未派里路线
// 排成一条线的几台，当一组换人。比如 11/28 Dave + Sylvia 一条线、Ashlyn + Sylvia 一条线，两组分别拖给
// Eason 和 Blu，这三台就派完了。判断和单张一样：目标师傅接不接得上、谁得让出来、能不能互换。

export type GroupMove = { orderIds: string[]; from: string | null; to: string | null }

export function checkGroupMove(day: BoardDay, m: GroupMove, ctx: { nameOf: (id: string) => string; activeIds: Set<string>; started: (s: BoardStop) => boolean; today: string }): MoveCheck {
  if (m.orderIds.length === 1) return checkMove(day, { orderId: m.orderIds[0], from: m.from, to: m.to }, ctx)
  const none: MoveCheck = { block: null, clashes: [], worstLate: null, warnings: [], swap: null }
  const stops = m.orderIds.map((id) => day.stops.find((s) => s.id === id))
  if (!m.orderIds.length || stops.some((s) => !s)) return { ...none, block: "这一天找不到这几单，刷新一下" }
  const group = stops as BoardStop[]
  const label = (list: BoardStop[]) => list.map((s) => `${s.time} ${s.name}`).join("、")
  if (m.from === m.to) return { ...none, block: "没有变" }
  const began = group.filter((s) => ctx.started(s))
  if (began.length) return { ...none, block: `${label(began)} 已经开始或者做完了，不能再换人` }
  if (m.from !== null) {
    const gone = group.filter((s) => !s.chefIds.includes(m.from!))
    if (gone.length) return { ...none, block: `${ctx.nameOf(m.from)} 已经不在 ${label(gone)} 上了，刷新一下` }
  } else {
    const full = group.filter((s) => shortOf(day, s) <= 0)
    if (full.length) return { ...none, block: `${label(full)} 师傅已经派够了` }
  }
  if (m.to !== null) {
    const on = group.filter((s) => s.chefIds.includes(m.to!))
    if (on.length) return { ...none, block: `${ctx.nameOf(m.to)} 已经在 ${label(on)} 上了` }
    if (!ctx.activeIds.has(m.to)) return { ...none, block: `${ctx.nameOf(m.to)} 现在不在可派名单里` }
    // 这几台自己连起来一个人跑不跑得过来（未派里的组是路线算好的，一般跑得过来）
    const own = chainOf(day, m.orderIds)
    if (own.links.some((l) => l.worstLate > day.params.lateLimit)) return { ...none, block: `这 ${group.length} 台连起来一个人跑不过来（拖满迟到超过 ${day.params.lateLimit} 分），分开拖` }
  }

  const warnings: string[] = []
  let clashes: string[] = []
  let worstLate: number | null = null
  let swap: MoveCheck["swap"] = null

  if (m.to !== null) {
    const toName = ctx.nameOf(m.to)
    clashes = clashesFor(day, ordersOf(day, m.to), m.orderIds)
    const after = chainOf(day, [...ordersOf(day, m.to).filter((id) => !clashes.includes(id)), ...m.orderIds])
    worstLate = after.worst
    if (after.unknownDrive) warnings.push("有一场地址没定位到，那段车程按 0 分钟算，实际可能更紧")
    if (worstLate !== null && worstLate > day.params.lateOk) warnings.push(`${toName} 这天拖满的话会迟到 ${worstLate} 分（超过 ${day.params.lateOk} 分，按规矩要给客人补偿）`)
    else if (worstLate !== null && worstLate > 0) warnings.push(`${toName} 这天拖满的话会迟到 ${worstLate} 分`)
    for (const s of group) {
      if (NOVICE_NAMES.includes(toName) && (s.difficulty?.score ?? 0) >= 3) warnings.push(`${s.time} ${s.name} 难 ${s.difficulty!.score}，派给新手 ${toName}`)
      if (toName === "John" && SAN_DIEGO.test(s.address)) warnings.push(`John 不去圣地亚哥（${s.time} ${s.name}）`)
      if (toName === "Eason" && s.guests > 15) warnings.push(`Eason 只接 15 人以下（${s.time} ${s.name} ${s.guests} 人）`)
      if ((s.helperIds ?? []).includes(m.to)) warnings.push(`${toName} 原来是 ${s.time} ${s.name} 的帮手，会改成师傅`)
    }
    if (toName === "易非") warnings.push("易非只当帮手")

    // 冲突的单换给拖出来的那位：他少了这一组，再接这几单接不接得上。
    if (clashes.length) {
      if (m.from === null) swap = { ok: false, reason: "从未派拖过来的，没有人可以换" }
      else {
        const fromKeep = ordersOf(day, m.from).filter((id) => !m.orderIds.includes(id))
        const already = clashes.filter((id) => day.stops.find((s) => s.id === id)?.chefIds.includes(m.from!))
        if (already.length) swap = { ok: false, reason: `${ctx.nameOf(m.from)} 已经在那单上了` }
        else {
          const back = clashesFor(day, fromKeep, clashes)
          swap = back.length ? { ok: false, reason: `换过去 ${ctx.nameOf(m.from)} 也接不上` } : { ok: true, reason: null }
        }
      }
    }
  }

  if (m.from !== null) for (const s of group) if (s.requestedChefId && s.requestedChefId === m.from) warnings.push(`${s.time} ${s.name} 客人点名要 ${ctx.nameOf(m.from)}`)
  if (m.to === null) {
    for (const s of group) {
      const left = s.chefIds.length - 1
      warnings.push(left <= 0 ? `${s.time} ${s.name} 拿掉后没有师傅了` : `${s.time} ${s.name} 要 ${Math.max(1, s.plan.chefs)} 位师傅，拿掉后剩 ${left} 位`)
    }
  }
  if (day.date === ctx.today) warnings.push("今天的单，原来的师傅可能已经在备料了")
  return { block: null, clashes, worstLate, warnings, swap }
}

/** 整组换人之后每单的师傅名单：组里每单 from 换成 to；冲突的单按选择换给 from 或者拿掉 to。 */
export function teamsAfterGroup(day: BoardDay, m: GroupMove, clashes: string[], resolve: "swap" | "unassign"): Array<{ orderId: string; team: string[] }> {
  const teamOf = (id: string) => day.stops.find((s) => s.id === id)?.chefIds ?? []
  const out: Array<{ orderId: string; team: string[] }> = []
  for (const oid of m.orderIds) {
    let main = teamOf(oid).filter((id) => id !== m.from)
    if (m.from === null && m.to !== null) {
      // 从未派拖来的：先占不可派的人留下的位置，把他换下来（一次换一个）
      const s = day.stops.find((x) => x.id === oid)
      const gone = s ? offHolders(day, s)[0] : undefined
      if (gone && s && s.chefIds.length >= Math.max(1, s.plan.chefs)) main = main.filter((id) => id !== gone)
    }
    if (m.to !== null && !main.includes(m.to)) main.push(m.to)
    out.push({ orderId: oid, team: main })
  }
  for (const cid of clashes) {
    const t = teamOf(cid).filter((id) => id !== m.to)
    if (resolve === "swap" && m.from !== null && !t.includes(m.from)) t.push(m.from)
    out.push({ orderId: cid, team: t })
  }
  return out
}

/**
 * 这位师傅在这一场分到的折算人数：平分是 ÷ 派上的人数；派工上记了不一样的人头
 * （stop.shares，老板 2026-12-15 Steven / Sisi 26 / 15）按人头比。
 */
export function headsOf(s: BoardStop, chefId: string): number {
  const f = s.shares?.[chefId]
  return f != null ? s.guests * f : s.guests / Math.max(1, s.chefIds.length)
}

/** 拖完以后这场的人数怎么分：名单没变就照现在（含按人头比），变了就回到平分（派工接口会把人头清掉重分）。 */
export function headsAfter(s: BoardStop, team: string[], chefId: string): number {
  if (!team.includes(chefId)) return 0
  const same = team.length === s.chefIds.length && team.every((id) => s.chefIds.includes(id))
  return same ? headsOf(s, chefId) : s.guests / Math.max(1, team.length)
}

/** 每位师傅这周的折算人数（多位师傅同场平分，记了人头的按人头比），和份额饼图同一个口径。 */
export function weekHeads(days: BoardDay[]): Map<string, { heads: number; parties: number }> {
  const out = new Map<string, { heads: number; parties: number }>()
  for (const d of days) {
    for (const s of d.stops) {
      for (const id of s.chefIds) {
        const cur = out.get(id) ?? { heads: 0, parties: 0 }
        cur.heads += headsOf(s, id)
        cur.parties += 1
        out.set(id, cur)
      }
    }
  }
  return out
}

/** day-map 返回的一位员工（role 见 lib/staff-roles：chef / apprentice / temp / logistics）。 */
export type BoardChef = { id: string; name: string; active: boolean; canHelp: boolean; role?: string | null }

/**
 * 板上列哪些人（老板 2026-12-10「不可派的这些人需要隐藏掉」「sam 和 albert 是临时工 一般也需要隐藏」）：
 * - 可派的人都列，这周没单也列（拖单要有格子可放）；
 * - 不可派的人收起来，这周手上还有单也收——off 和 offParties 交给板子上面那一行写"还有几单"，单不会悄悄不见；
 * - 临时工这周没单就收起来，有单照列。
 * showAll（点"显示"）把收起来的都列回来。排序和饼图一样：这周人数多的在前，再按单数、派单顺序、名字。
 */
export function boardRows(
  days: BoardDay[],
  chefs: BoardChef[],
  opts: { rotation: readonly string[]; showAll: boolean },
): { rows: string[]; off: string[]; offParties: number; idleTemps: string[] } {
  const totals = weekHeads(days)
  const can = (c: BoardChef) => c.active && c.canHelp
  const off = chefs.filter((c) => !can(c) && totals.has(c.id))
  const idleTemps = chefs.filter((c) => can(c) && c.role === "temp" && !totals.has(c.id))
  const hidden = new Set([...off, ...idleTemps].map((c) => c.id))
  const rank = (c: BoardChef) => {
    const i = opts.rotation.indexOf(c.name)
    return i >= 0 ? i : opts.rotation.length
  }
  const heads = (c: BoardChef) => totals.get(c.id)?.heads ?? 0
  const parties = (c: BoardChef) => totals.get(c.id)?.parties ?? 0
  const order = (a: BoardChef, b: BoardChef) => heads(b) - heads(a) || parties(b) - parties(a) || rank(a) - rank(b) || a.name.localeCompare(b.name)
  const ids = (list: BoardChef[]) => [...list].sort(order).map((c) => c.id)
  const offIds = new Set(off.map((c) => c.id))
  return {
    rows: ids(chefs.filter((c) => (can(c) || totals.has(c.id)) && (opts.showAll || !hidden.has(c.id)))),
    off: ids(off),
    offParties: days.reduce((n, d) => n + d.stops.filter((s) => s.chefIds.some((id) => offIds.has(id))).length, 0),
    idleTemps: ids(idleTemps),
  }
}

/**
 * 未派那一格怎么成组：按这天的路线方案（日历地图里定下来的那版，没定就是"稳妥"）一条线一条线看，
 * 线上还缺人的单凑成一组（两台以上才算连台）。要两位师傅的单会在两条线上，各占一个空位；
 * 一单缺几位最多出现几次。剩下没成组的单张显示。
 */
export function unassignedGroups(day: BoardDay, chains: string[][]): { groups: string[][]; singles: string[] } {
  const left = new Map<string, number>()
  for (const s of day.stops) {
    const short = shortOf(day, s)
    if (short > 0) left.set(s.id, short)
  }
  const groups: string[][] = []
  for (const c of chains) {
    const members = c.filter((id) => (left.get(id) ?? 0) > 0)
    if (members.length < 2) continue
    groups.push(members)
    for (const id of members) left.set(id, (left.get(id) ?? 0) - 1)
  }
  const singles = day.stops.filter((s) => (left.get(s.id) ?? 0) > 0).map((s) => s.id)
  return { groups, singles }
}
