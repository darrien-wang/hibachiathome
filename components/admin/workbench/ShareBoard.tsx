"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { adminJson } from "./api"
import { askConfirm, askPrompt, tell } from "./ask"
import { Dialog, DialogHead, Tag } from "./ui"
import { addDays, dowZh, md, ptToday } from "./helpers"
import { headsText } from "@/lib/party-heads"
import { hoursToParty } from "@/lib/dispatch-plan-order"
import { ROTATION, TARGET_CHEFS, TARGET_MAX, TARGET_MIN } from "@/lib/chef-share"
import { boardRows, checkGroupMove, headsAfter, headsOf, offHolders, shortOf, teamsAfterGroup, unassignedGroups, weekHeads, type BoardChef, type BoardDay, type BoardStop, type GroupMove, type MoveCheck } from "@/lib/share-move"
import { apprenticeSeats, apprenticesInCell, MAX_APPRENTICES } from "@/lib/apprentices"
import { notifyPreviewLines } from "@/lib/notify-preview"

// 份额页 · 拖单调人数（老板 2026-11-14「能够简单的分配每周的总人数，自主的给某些师傅加单和减单」）。
//
// 一行一位师傅、一列一天。单只能在同一天里换人（日期是客人的，不是我们的）。
// 拖下去先算：这位师傅这天接不接得上（和日历地图同一个算法），接不上的单要让出来——
// 换给拖出来的那位，或者放回未派；还有点名、新手、难度这些提醒。确认了才写。
// 写的时候只改名单不发短信（quiet），最后点"通知改动"一起通知，和日历地图同一个入口。
// 每一步都能撤销。
// 连台（老板 2026-11-26）：一位师傅这天两台以上框成一组，未派里按路线方案把一条线上的几台框成一组；
// 拖组上面那条"连台"就是整组一起换人，拖里面的单张还是只动这一张。

type DayResp = BoardDay & {
  chefs: BoardChef[]
  /** 外包的单（lib/outsourced.ts）：不上这张板，只看还欠不欠"不用去"的通知。stops 里只有直营的。 */
  outsourced?: Array<Pick<BoardStop, "id" | "name" | "time" | "pending">>
  /** 日历地图的路线方案（同一个接口），未派里成组用 */
  plans?: Array<{ key: string; chains: string[][] }>
  dayPlan?: { chosenKey: string | null }
}

/** 这天按哪版路线成组：日历地图里定下来的那版，没定就是"稳妥" */
// 备料单短信发没发（老板 2026-12-24「我现在有些时候不知道哪些单已经发了短信，哪些单没发短信，能不能标个颜色」）：
// 绿 = 发了（看过写「已看」），黄 = 还没发，红 = 发过以后单子改了还没通知。派对开始了、未派那行不上色。
const SHEET_LOOK = {
  seen: { bg: "#e6f4ea", edge: "#2e7d32", text: "已看", ink: "#1b5e20" },
  sent: { bg: "#e6f4ea", edge: "#2e7d32", text: "已发", ink: "#1b5e20" },
  none: { bg: "#fff4dc", edge: "#d99a00", text: "未发", ink: "#8a5a00" },
  stale: { bg: "var(--color-accent-100)", edge: "var(--color-accent)", text: "改了没通知", ink: "var(--color-accent-700)" },
} as const
const sheetLook = (s: BoardStop, chef: string | null) => (chef === null || !s.sheet ? null : SHEET_LOOK[s.sheet[chef] ?? "none"])

const chainsOf = (d: DayResp): string[][] => (d.plans?.find((p) => p.key === d.dayPlan?.chosenKey) ?? d.plans?.find((p) => p.key === "safe") ?? d.plans?.[0])?.chains ?? []

type Drag = { orderIds: string[]; from: string | null; date: string; group: boolean }
type Proposal = { move: GroupMove; date: string; check: MoveCheck }
type Undo = { label: string; teams: Array<{ orderId: string; team: string[] }>; dates: string[] }

const UNASSIGNED = "__none__"
const cellKey = (chef: string | null, date: string) => `${chef ?? UNASSIGNED}|${date}`

export function ShareBoard({ adminKey, week, isMobile, onOpenOrder, onChanged }: { adminKey: string; week: string; isMobile: boolean; onOpenOrder: (id: string) => void; onChanged: () => Promise<void> | void }) {
  const dates = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(week, i)), [week])
  const [days, setDays] = useState<Record<string, DayResp | null>>({})
  const [err, setErr] = useState<string | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const [busy, setBusy] = useState(false)
  const [history, setHistory] = useState<Undo[]>([])
  // 只看一位师傅（老板 2026-11-19「截图给师傅看，需要看日期，但是不想让他看到其他人的排单」）。
  const [only, setOnly] = useState<string | null>(null)
  // 收起来的人（不可派的、这周没单的临时工）要不要列出来（老板 2026-12-10）
  const [showAll, setShowAll] = useState(false)
  const today = ptToday()

  const loadDay = useCallback(
    async (date: string) => {
      const r = await adminJson<DayResp>(adminKey, `/api/admin/day-map?date=${date}`)
      setDays((cur) => ({ ...cur, [date]: { ...r, date } }))
    },
    [adminKey],
  )
  const loadAll = useCallback(async () => {
    setErr(null)
    try {
      await Promise.all(dates.map((d) => loadDay(d)))
    } catch (e) {
      setErr(e instanceof Error ? e.message : "读不出来")
    }
  }, [dates, loadDay])
  useEffect(() => {
    setDays({})
    setHistory([])
    void loadAll()
  }, [loadAll])

  const loaded = dates.map((d) => days[d]).filter((d): d is DayResp => !!d)
  const staff = useMemo(() => {
    const m = new Map<string, BoardChef>()
    for (const d of loaded) for (const c of d.chefs ?? []) m.set(c.id, c)
    return m
  }, [loaded])
  const nameOf = useCallback((id: string) => staff.get(id)?.name ?? "?", [staff])
  const activeIds = useMemo(() => new Set([...staff.values()].filter((c) => c.active && c.canHelp).map((c) => c.id)), [staff])
  const totals = useMemo(() => weekHeads(loaded), [loaded])

  // 行：跟上面饼图一样按这周人数从多到少（老板 2026-11-26），一样多再按单数，再按派单顺序；最后是未派。
  // 不可派的人、这周没单的临时工收起来（老板 2026-12-10），上面一行写着收了谁，点"显示"列回来。
  // 拖完单人数变了，行会跟着重排。
  const { rows, off, offParties, idleTemps } = useMemo(() => boardRows(loaded, [...staff.values()], { rotation: ROTATION, showAll }), [loaded, staff, showAll])

  const cellBody = (chef: string | null, date: string) => {
    const d = days[date]
    if (!d) return null
    if (chef !== null) {
      const list = stopsIn(chef, date)
      return list.length >= 2 ? chainBox(list.map((s) => s.id), chef, date, `g|${chef}|${date}`) : list.map((s) => card(s, chef, date))
    }
    const { groups, singles } = unassignedGroups(d, chainsOf(d))
    return (
      <>
        {groups.map((g, i) => chainBox(g, null, date, `g|none|${date}|${i}`))}
        {singles.map((id) => d.stops.find((s) => s.id === id)).filter((s): s is BoardStop => !!s).map((s) => card(s, null, date))}
      </>
    )
  }

  const stopsIn = (chef: string | null, date: string) => {
    const d = days[date]
    if (!d) return []
    if (chef === null) return d.stops.filter((s) => shortOf(d, s) > 0)
    return d.stops.filter((s) => s.chefIds.includes(chef))
  }

  const propose = (move: GroupMove, date: string) => {
    const d = days[date]
    if (!d) return
    const check = checkGroupMove(d, move, {
      nameOf,
      activeIds,
      today,
      started: (s) => (hoursToParty(`${date}T${String(Math.floor(s.startMin / 60)).padStart(2, "0")}:${String(s.startMin % 60).padStart(2, "0")}:00`) ?? 1) <= 0,
    })
    setProposal({ move, date, check })
  }
  const dropOn = (chef: string | null, date: string) => {
    const g = drag
    setDrag(null)
    setOver(null)
    if (!g || g.date !== date || g.from === chef) return
    propose({ orderIds: g.orderIds, from: g.from, to: chef }, date)
  }

  const apply = async (resolve: "swap" | "unassign") => {
    if (!proposal || busy) return
    const d = days[proposal.date]
    if (!d) return
    const teams = teamsAfterGroup(d, proposal.move, proposal.check.clashes, resolve)
    const before = teams.map((t) => ({ orderId: t.orderId, team: d.stops.find((s) => s.id === t.orderId)?.chefIds ?? [] }))
    setBusy(true)
    try {
      for (const t of teams) {
        await adminJson(adminKey, "/api/admin/chefs", { body: { action: "assign", quiet: true, order_id: t.orderId, staff_member_ids: t.team } })
      }
      const moved = proposal.move.orderIds.map((id) => d.stops.find((x) => x.id === id)).filter((x): x is BoardStop => !!x)
      const what = moved.length > 1 ? `连台 ${moved.map((x) => x.name.split(/\s+/)[0]).join(" + ")}` : `${moved[0]?.time ?? ""} ${moved[0]?.name ?? ""}`
      setHistory((h) => [...h, { label: `${md(proposal.date)} ${what}`, teams: before, dates: [proposal.date] }])
      setProposal(null)
    } catch (e) {
      void tell({ title: "没改成", message: e instanceof Error ? e.message : "出错了" })
    } finally {
      await loadDay(proposal.date).catch(() => undefined)
      await onChanged()
      setBusy(false)
    }
  }

  const undo = async () => {
    const last = history[history.length - 1]
    if (!last || busy) return
    if (!(await askConfirm({ title: "撤销上一步", message: `${last.label}：名单改回去（同一天被顶掉的单也一起改回）。`, okLabel: "撤销" }))) return
    setBusy(true)
    try {
      for (const t of last.teams) await adminJson(adminKey, "/api/admin/chefs", { body: { action: "assign", quiet: true, order_id: t.orderId, staff_member_ids: t.team } })
      setHistory((h) => h.slice(0, -1))
    } catch (e) {
      void tell({ title: "没撤销成", message: e instanceof Error ? e.message : "出错了" })
    } finally {
      await Promise.all(last.dates.map((x) => loadDay(x).catch(() => undefined)))
      await onChanged()
      setBusy(false)
    }
  }

  // 通知改动：和日历地图同一个入口——拿着备料单却被换下的说"不用去"，新上来的、这单发过备料单的补发。
  // 外包的单也算：外包前拿过备料单的人要告诉他不用去。
  const pending = loaded.flatMap((d) => [...d.stops, ...(d.outsourced ?? [])].filter((s) => (s.pending?.add.length ?? 0) + (s.pending?.remove.length ?? 0) > 0).map((s) => ({ d, s })))
  const notify = async () => {
    if (!pending.length || busy) return
    const ok = await askConfirm({
      title: `通知改动 · ${pending.length} 单`,
      message: [
        ...notifyPreviewLines(
          pending.map(({ d, s }) => ({ label: `${md(d.date)} ${s.time} ${s.name.split(/\s+/)[0]}`, add: s.pending!.add, remove: s.pending!.remove })),
          nameOf,
        ),
        "",
        "每位师傅只收一条短信（从 213 线发），新加的单带备料单链接，不用去的单旧链接作废。",
      ].join("\n"),
      okLabel: "发送",
    })
    if (!ok) return
    setBusy(true)
    try {
      const r = await adminJson<{ lines?: string[] }>(adminKey, "/api/admin/chefs", { body: { action: "notify_batch", order_ids: pending.map(({ s }) => s.id) } })
      void tell({ title: "改动已通知", message: (r.lines ?? []).join("\n") || "没有要发的" })
    } catch (e) {
      void tell({ title: "没发出去", message: e instanceof Error ? e.message : "出错了" })
    } finally {
      await loadAll()
      setBusy(false)
    }
  }

  // 学徒占位（老板 2026-12-18，lib/apprentices.ts）：师傅自己带的人，只写名字和跟谁。不进人头、份额、
  // 工钱和结算，不发短信，所以不进撤销记录也不进"通知改动"：拿掉就点 ×。
  const saveApprentices = async (s: BoardStop, date: string, next: Array<{ name: string; with: string | null }>) => {
    if (busy) return
    setBusy(true)
    try {
      await adminJson(adminKey, "/api/admin/chefs", { body: { action: "set_apprentices", order_id: s.id, apprentices: next } })
    } catch (e) {
      void tell({ title: "学徒没存上", message: e instanceof Error ? e.message : "出错了" })
    } finally {
      await loadDay(date).catch(() => undefined)
      setBusy(false)
    }
  }
  const addApprentice = async (s: BoardStop, chef: string | null, date: string) => {
    const name = await askPrompt({
      title: `加学徒 · ${md(date)} ${s.time} ${s.name.split(/\s+/)[0]}`,
      message: `${chef ? `跟 ${nameOf(chef)}。` : ""}只是占位：不算人头、不拿工钱、不进结算，系统也不给学徒发短信，工钱师傅自己私下给。名字可以不填。`,
      placeholder: "学徒",
      okLabel: "加上",
    })
    if (name === null) return
    const cur = (s.apprentices ?? []).map((a) => ({ name: a.name, with: a.with }))
    await saveApprentices(s, date, [...cur, { name, with: chef }])
  }
  const removeApprentice = async (s: BoardStop, date: string, index: number) => {
    const a = s.apprentices?.[index]
    if (!a) return
    if (!(await askConfirm({ title: "拿掉学徒", message: `${a.name}${a.with ? `（跟 ${nameOf(a.with)}）` : ""}从这单拿掉。`, okLabel: "拿掉" }))) return
    await saveApprentices(
      s,
      date,
      (s.apprentices ?? []).filter((_, i) => i !== index).map((x) => ({ name: x.name, with: x.with })),
    )
  }

  // 几位主厨按人头分（老板 2026-12-26「给 sisi 分配 15 人 给 gary 分配剩下的」）：从点开的这位开始一位一位填，
  // 最后一位自动拿剩下的。填的是真实人数（大人 + 小孩），工钱、桌椅、卡上小费都按这个比；份额页显示折算人数。
  const splitHeads = async (s: BoardStop, chef: string, date: string) => {
    const shares = s.shares
    const sharing = shares ? s.chefIds.filter((id) => (shares[id] ?? 0) > 0 || Object.values(shares).every((v) => v === 0)) : s.chefIds
    if (sharing.length < 2 || !sharing.includes(chef)) return
    const people = s.people ?? Math.round(s.guests)
    const order = [chef, ...sharing.filter((id) => id !== chef)]
    const label = `${md(date)} ${s.time} ${s.name.split(/\s+/)[0]}`
    const got: Record<string, number> = {}
    let left = people
    for (let i = 0; i < order.length - 1; i++) {
      const id = order[i]
      const now = Math.round(people * (shares?.[id] ?? 1 / sharing.length))
      const rest = order.slice(i + 1).map(nameOf).join("、")
      const v = await askPrompt({
        title: `按人头分 · ${label}`,
        message: `共 ${people} 位${s.headsNote ? `（${s.headsNote}）` : ""}。${nameOf(id)} 分几位？剩下的${i === order.length - 2 ? "给" : "再分给"} ${rest}。填「平分」就改回平分。`,
        defaultValue: String(Math.min(now, left)),
        inputMode: "decimal",
        okLabel: "下一步",
      })
      if (v === null) return
      if (v.trim() === "平分") {
        await saveShares(s, date, null, "改回平分")
        return
      }
      const n = Number(v.trim())
      if (!Number.isInteger(n) || n < 0 || n > left) {
        void tell({ title: "人数不对", message: `要填 0 到 ${left} 之间的整数。` })
        return
      }
      got[id] = n
      left -= n
    }
    got[order[order.length - 1]] = left
    const summary = order.map((id) => `${nameOf(id)} ${got[id]} 位`).join("，")
    if (!(await askConfirm({ title: `按人头分 · ${label}`, message: `${summary}。工钱、桌椅、卡上小费都按这个比分；不发短信。`, okLabel: "存上" }))) return
    await saveShares(s, date, got, summary)
  }
  const saveShares = async (s: BoardStop, date: string, shares: Record<string, number> | null, summary: string) => {
    if (busy) return
    setBusy(true)
    try {
      await adminJson(adminKey, "/api/admin/chefs", { body: { action: "set_shares", order_id: s.id, shares } })
    } catch (e) {
      void tell({ title: "人头没存上", message: e instanceof Error ? `${summary}：${e.message}` : "出错了" })
    } finally {
      await loadDay(date).catch(() => undefined)
      setBusy(false)
    }
  }

  const targetNote = (id: string) => {
    if (!TARGET_CHEFS.includes(nameOf(id))) return null
    const h = totals.get(id)?.heads ?? 0
    if (h < TARGET_MIN) return { text: `差 ${headsText(Math.round((TARGET_MIN - h) * 10) / 10)}`, warn: true }
    if (h > TARGET_MAX) return { text: `超 ${headsText(Math.round((h - TARGET_MAX) * 10) / 10)}`, warn: true }
    return { text: `${TARGET_MIN}–${TARGET_MAX} 内`, warn: false }
  }

  const card = (s: BoardStop, chef: string | null, date: string) => {
    const share = chef === null ? s.guests : headsOf(s, chef)
    const d0 = days[date]
    const short = d0 ? shortOf(d0, s) : Math.max(1, s.plan.chefs) - s.chefIds.length - apprenticeSeats(s.apprentices, s.chefIds.length)
    const replaces = chef === null && d0 ? offHolders(d0, s) : []
    const picked = !!drag && !drag.group && drag.orderIds[0] === s.id && drag.from === chef
    const cellApprentices = apprenticesInCell(s.apprentices ?? [], s.chefIds, chef)
    const apprenticeText = (a: { name: string }) => (a.name === "学徒" ? "学徒" : `学徒 ${a.name}`)
    const look = sheetLook(s, chef)
    const smallBtn = { minHeight: 30, border: "1px solid var(--color-accent)", background: "var(--color-surface)", color: "var(--color-accent-700)", font: "inherit", fontSize: 12, fontWeight: 700, cursor: "pointer" } as const
    return (
      <div
        key={`${s.id}|${chef ?? ""}`}
        draggable={!busy}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = "move"
          e.dataTransfer.setData("text/plain", s.id)
          e.stopPropagation()
          setDrag({ orderIds: [s.id], from: chef, date, group: false })
        }}
        onDragEnd={() => {
          setDrag(null)
          setOver(null)
        }}
        onClick={(e) => {
          e.stopPropagation()
          // 手机/iPad 没有拖：先点单，再点同一天要给的那一格。再点一下取消。
          // 已经拿起一张单时点到另一格里的单，算点那一格（iPad 2026-11-26：格子被单占满就没处点了）。
          if (drag && !picked && drag.date === date && drag.from !== chef) {
            dropOn(chef, date)
            return
          }
          setDrag(picked ? null : { orderIds: [s.id], from: chef, date, group: false })
        }}
        onDoubleClick={() => onOpenOrder(s.id)}
        title={`${s.time} ${s.name} · ${s.address}\n双击打开订单`}
        style={{
          border: picked ? "2px solid var(--color-accent)" : "1px solid var(--color-line)",
          ...(look ? { borderLeft: `4px solid ${look.edge}` } : {}),
          background: look ? look.bg : "var(--color-bg)",
          padding: "3px 5px",
          fontSize: 12,
          lineHeight: 1.3,
          cursor: busy ? "default" : "grab",
          marginBottom: 4,
          userSelect: "none",
        }}
      >
        <div style={{ fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {s.time.replace(/:00(?= )/, "")} {s.name.split(/\s+/)[0]}
        </div>
        <div style={{ color: "var(--color-neutral-600)", whiteSpace: "nowrap" }}>
          {headsText(Math.round(share * 10) / 10)} 人{s.chefIds.length > 1 && chef !== null ? `/${headsText(s.guests)}` : ""}
          {s.difficulty && s.difficulty.score >= 3 ? <span style={{ color: s.difficulty.score >= 4 ? "var(--color-accent)" : undefined }}> · 难{s.difficulty.score}</span> : null}
          {chef === null && s.chefIds.length > 0 ? <span style={{ color: "var(--color-accent)" }}> · 缺{short}</span> : null}
          {replaces.length ? <span style={{ color: "var(--color-accent)" }}> · 替 {replaces.map(nameOf).join("、")}</span> : null}
          {look ? <span style={{ color: look.ink, fontWeight: 700 }}> · {look.text}</span> : null}
        </div>
        {cellApprentices.length ? (
          <div title="学徒占位：不算人头、不拿工钱、不进结算" style={{ color: "var(--color-neutral-600)", fontSize: 11.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            +
            {cellApprentices.map((a, i) => (
              <span key={a.index}>
                {i ? "、" : ""}
                {apprenticeText(a)}
                {a.stranded && a.with ? <span style={{ color: "var(--color-accent)" }}>（跟的 {nameOf(a.with)} 已不在这单）</span> : null}
              </span>
            ))}
          </div>
        ) : null}
        {picked ? (
          <>
            {cellApprentices.length ? (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 4 }}>
                {cellApprentices.map((a) => (
                  <button
                    key={a.index}
                    type="button"
                    title="从这单拿掉这个学徒"
                    onClick={(e) => {
                      e.stopPropagation()
                      setDrag(null)
                      void removeApprentice(s, date, a.index)
                    }}
                    style={{ ...smallBtn, flex: "1 1 auto", padding: "0 6px" }}
                  >
                    {apprenticeText(a)} ×
                  </button>
                ))}
              </div>
            ) : null}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 4 }}>
              {/* 触屏没有双击：拿起来的单多一个「打开订单」（iPad 2026-11-26）。 */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  setDrag(null)
                  onOpenOrder(s.id)
                }}
                style={{ ...smallBtn, flex: 1 }}
              >
                打开订单
              </button>
              {chef !== null && s.chefIds.length > 1 ? (
                <button
                  type="button"
                  title="几位师傅不平分：填每位分几位客人"
                  onClick={(e) => {
                    e.stopPropagation()
                    setDrag(null)
                    void splitHeads(s, chef, date)
                  }}
                  style={{ ...smallBtn, flex: 1 }}
                >
                  分人头
                </button>
              ) : null}
              {(s.apprentices?.length ?? 0) < MAX_APPRENTICES ? (
                <button
                  type="button"
                  title={chef ? `加一个跟 ${nameOf(chef)} 的学徒（占位，不算工钱）` : "加一个学徒（占位，不算工钱）"}
                  onClick={(e) => {
                    e.stopPropagation()
                    setDrag(null)
                    void addApprentice(s, chef, date)
                  }}
                  style={{ ...smallBtn, flex: 1 }}
                >
                  ＋学徒
                </button>
              ) : null}
            </div>
          </>
        ) : null}
      </div>
    )
  }

  // 连台框：上面一条"连台 · N 台"拖它 = 整组换人（触屏点它拿起整组）；里面的单张照旧单独拖。
  const chainBox = (ids: string[], chef: string | null, date: string, key: string) => {
    const d = days[date]
    const list = ids.map((id) => d?.stops.find((s) => s.id === id)).filter((s): s is BoardStop => !!s)
    const picked = !!drag && drag.group && drag.from === chef && drag.date === date && drag.orderIds.join() === ids.join()
    const heads = list.reduce((n, s) => n + (chef === null ? s.guests : headsOf(s, chef)), 0)
    return (
      <div key={key} style={{ border: picked ? "2px solid var(--color-accent)" : "1px dashed var(--color-neutral-400, #999)", padding: picked ? 2 : 3, marginBottom: 4, background: picked ? "var(--color-accent-100)" : undefined }}>
        <div
          draggable={!busy}
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = "move"
            e.dataTransfer.setData("text/plain", ids.join(","))
            setDrag({ orderIds: ids, from: chef, date, group: true })
          }}
          onDragEnd={() => {
            setDrag(null)
            setOver(null)
          }}
          onClick={(e) => {
            e.stopPropagation()
            if (drag && !picked && drag.date === date && drag.from !== chef) {
              dropOn(chef, date)
              return
            }
            setDrag(picked ? null : { orderIds: ids, from: chef, date, group: true })
          }}
          title={`连台 ${list.length} 台：${list.map((s) => `${s.time} ${s.name}`).join("、")}\n拖这一条 = 整组一起换人；拖下面的单张只动那一张`}
          style={{ fontSize: 11, fontWeight: 700, color: picked ? "var(--color-accent-700)" : "var(--color-neutral-600)", padding: "2px 3px 4px", cursor: busy ? "default" : "grab", userSelect: "none", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minHeight: 22 }}
        >
          ⇅ 连台 {list.length} 台 · {headsText(Math.round(heads * 10) / 10)} 人
        </div>
        {list.map((s) => card(s, chef, date))}
      </div>
    )
  }

  const cell = (chef: string | null, date: string) => {
    const k = cellKey(chef, date)
    const can = !!drag && drag.date === date && drag.from !== chef
    return (
      <td
        key={k}
        onDragOver={(e) => {
          if (!can) return
          e.preventDefault()
          if (over !== k) setOver(k)
        }}
        onDragLeave={() => over === k && setOver(null)}
        onDrop={(e) => {
          e.preventDefault()
          dropOn(chef, date)
        }}
        onClick={() => can && dropOn(chef, date)}
        style={{
          verticalAlign: "top",
          padding: 4,
          minWidth: 92,
          borderBottom: "1px solid var(--color-line)",
          borderLeft: "1px solid var(--color-line)",
          background: over === k ? "var(--color-accent-100)" : can ? "var(--color-neutral-100)" : drag && drag.date !== date ? "var(--color-bg)" : undefined,
          opacity: drag && drag.date !== date ? 0.45 : 1,
          cursor: can ? "copy" : undefined,
        }}
      >
        {cellBody(chef, date)}
      </td>
    )
  }

  const p = proposal
  const pStops = p ? p.move.orderIds.map((id) => days[p.date]?.stops.find((s) => s.id === id)).filter((s): s is BoardStop => !!s) : []
  const pStop = pStops[0] ?? null
  const delta = (id: string | null) => {
    if (!p || id === null || !pStop) return null
    const now = totals.get(id)?.heads ?? 0
    const d = days[p.date]
    if (!d) return null
    const teams = teamsAfterGroup(d, p.move, p.check.clashes, p.check.swap?.ok ? "swap" : "unassign")
    let after = now
    for (const t of teams) {
      const s = d.stops.find((x) => x.id === t.orderId)
      if (!s) continue
      const was = s.chefIds.includes(id) ? headsOf(s, id) : 0
      const will = headsAfter(s, t.team, id)
      after += will - was
    }
    return `${nameOf(id)} 这周 ${headsText(Math.round(now * 10) / 10)} → ${headsText(Math.round(after * 10) / 10)} 人`
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
        <div style={{ fontWeight: 700, fontSize: 15 }}>{only ? `${nameOf(only)} · 这周排班` : "拖单调人数"}</div>
        {only ? null : (
          <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>
            {isMobile ? "先点一张单，再点同一天要给的那一格" : "把单拖到同一天另一位师傅那一格；触屏上先点单再点格子"} · 拖「连台」那条 = 整组一起换人 · 点一下单能打开订单 · 改完先不发短信
          </div>
        )}
        <span style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>
          <label style={{ fontSize: 12, display: "inline-flex", alignItems: "center", gap: 4 }} title="截图给师傅看：只留他这一行">
            只看
            <select value={only ?? ""} onChange={(e) => setOnly(e.target.value || null)} style={{ font: "inherit", fontSize: 13, padding: "4px 6px", minHeight: 32 }}>
              <option value="">全部师傅</option>
              {rows.map((id) => (
                <option key={id} value={id}>
                  {nameOf(id)}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn btn-secondary btn-sm" disabled={!history.length || busy} onClick={() => void undo()}>
            撤销上一步{history.length ? `（${history.length}）` : ""}
          </button>
          <button type="button" className={pending.length ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"} disabled={!pending.length || busy} onClick={() => void notify()} title="拿着备料单被换下的说不用去，新上来的补发备料单">
            通知改动{pending.length ? ` · ${pending.length} 单` : ""}
          </button>
        </span>
      </div>
      <div style={{ fontSize: 12, color: "var(--color-neutral-600)", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", margin: "4px 0" }}>
        <span>备料单短信：</span>
        {(["sent", "none", "stale"] as const).map((k) => (
          <span key={k} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <span style={{ width: 14, height: 12, background: SHEET_LOOK[k].bg, borderLeft: `4px solid ${SHEET_LOOK[k].edge}`, display: "inline-block" }} />
            {k === "sent" ? "已发 / 已看" : SHEET_LOOK[k].text}
          </span>
        ))}
        <span>· 开始了的单不标</span>
      </div>
      {!only && off.length + idleTemps.length > 0 ? (
        <div style={{ fontSize: 12, color: "var(--color-neutral-600)", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span>
            {showAll ? "收起来的人都列在下面了" : "已收起"}
            {off.length ? ` · 不可派的 ${off.map(nameOf).join("、")}${offParties ? `（这周手上还有 ${offParties} 单）` : ""}` : ""}
            {idleTemps.length ? ` · 这周没单的临时工 ${idleTemps.map(nameOf).join("、")}` : ""}
          </span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowAll((v) => !v)}>
            {showAll ? "收起" : "显示"}
          </button>
        </div>
      ) : null}
      {err ? <div style={{ color: "var(--color-accent)", fontSize: 13 }}>读不出来：{err}</div> : null}
      {loaded.length < dates.length && !err ? <div style={{ fontSize: 13, color: "var(--color-neutral-600)" }}>读取这周每天的单和车程…</div> : null}
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 760 }}>
          <thead>
            <tr>
              <th style={{ textAlign: "left", fontSize: 12, padding: "4px 6px", borderBottom: "2px solid var(--color-text)", minWidth: 110 }}>师傅 · 这周</th>
              {dates.map((d) => (
                <th key={d} style={{ textAlign: "left", fontSize: 12, padding: "4px 6px", borderBottom: "2px solid var(--color-text)", fontWeight: d === today ? 800 : 600 }}>
                  {md(d)} {dowZh(d)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(only ? [only].filter((id) => staff.has(id)) : rows).map((id) => {
              const t = totals.get(id)
              const note = only ? null : targetNote(id)
              return (
                <tr key={id}>
                  <td style={{ verticalAlign: "top", padding: "6px", borderBottom: "1px solid var(--color-line)", fontSize: 13 }}>
                    <div style={{ fontWeight: 700 }}>
                      {nameOf(id)}
                      {!activeIds.has(id) ? <span style={{ fontWeight: 400, fontSize: 11, color: "var(--color-neutral-600)" }}> · 不可派</span> : null}
                    </div>
                    <div>
                      {headsText(Math.round((t?.heads ?? 0) * 10) / 10)} 人 · {t?.parties ?? 0} 单
                    </div>
                    {note ? <div style={{ fontSize: 11, color: note.warn ? "var(--color-accent)" : "var(--color-neutral-600)" }}>{note.text}</div> : null}
                  </td>
                  {dates.map((d) => cell(id, d))}
                </tr>
              )
            })}
            {only ? null : <tr>
              <td style={{ verticalAlign: "top", padding: "6px", fontSize: 13 }}>
                <div style={{ fontWeight: 700 }}>未派</div>
                <div style={{ fontSize: 11, color: "var(--color-neutral-600)" }}>拖到这里 = 拿掉这位师傅</div>
              </td>
              {dates.map((d) => cell(null, d))}
            </tr>}
          </tbody>
        </table>
      </div>

      {p && pStop ? (
        <Dialog onClose={() => !busy && setProposal(null)} width={520}>
          <DialogHead
            title={pStops.length > 1 ? `${md(p.date)} 连台 ${pStops.length} 台` : `${md(p.date)} ${pStop.time} ${pStop.name}`}
            lines={[
              ...(pStops.length > 1 ? pStops.map((s) => `${s.time} ${s.name} · ${headsText(s.guests)} 人`) : [`${headsText(pStop.guests)} 人`]),
              `${p.move.from ? nameOf(p.move.from) : "未派"} → ${p.move.to ? nameOf(p.move.to) : "未派"}${pStops.length > 1 ? "（整组）" : ""}`,
            ]}
            onClose={() => !busy && setProposal(null)}
          />
          <div style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 14 }}>
            {p.check.block ? (
              <div style={{ color: "var(--color-accent)", fontWeight: 700 }}>{p.check.block}</div>
            ) : (
              <>
                {p.check.clashes.length ? (
                  <div style={{ border: "2px solid var(--color-accent)", padding: 10 }}>
                    <div style={{ fontWeight: 700, marginBottom: 4 }}>{nameOf(p.move.to!)} 这天接不上下面这几单，得让出来：</div>
                    {p.check.clashes.map((cid) => {
                      const s = days[p.date]?.stops.find((x) => x.id === cid)
                      return <div key={cid}>{s ? `${s.time} ${s.name} · ${headsText(s.guests)} 人` : cid}</div>
                    })}
                    {p.check.swap && !p.check.swap.ok ? <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 4 }}>换给 {p.move.from ? nameOf(p.move.from) : "原来的人"} 不行：{p.check.swap.reason}</div> : null}
                  </div>
                ) : null}
                {p.check.warnings.length ? (
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {p.check.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                ) : (
                  <div style={{ color: "var(--color-neutral-600)" }}>{p.check.clashes.length ? "" : "接得上，没有要提醒的。"}</div>
                )}
                <div style={{ fontSize: 13 }}>
                  {[delta(p.move.from), delta(p.move.to)].filter(Boolean).map((x) => (
                    <div key={x!}>{x}</div>
                  ))}
                </div>
                <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>只改订单上的名单，不发短信；改完点"通知改动"再通知师傅。</div>
              </>
            )}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setProposal(null)}>
                {p.check.block ? "知道了" : "取消"}
              </button>
              {!p.check.block && p.check.clashes.length && p.check.swap?.ok ? (
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void apply("swap")}>
                  互换：冲突的给 {nameOf(p.move.from!)}
                </button>
              ) : null}
              {!p.check.block && p.check.clashes.length ? (
                <button type="button" className={p.check.swap?.ok ? "btn btn-secondary" : "btn btn-primary"} disabled={busy} onClick={() => void apply("unassign")}>
                  冲突的放回未派
                </button>
              ) : null}
              {!p.check.block && !p.check.clashes.length ? (
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void apply("unassign")}>
                  {busy ? "改…" : "确定"}
                </button>
              ) : null}
            </div>
          </div>
        </Dialog>
      ) : null}
      {drag && !proposal ? <Tag cls="tag-ink" style={{ alignSelf: "flex-start" }}>{drag.group ? `已选中连台 ${drag.orderIds.length} 台，点同一天要给的那一格；再点一下"连台"那条取消` : "已选中，点同一天要给的那一格；再点一下这张单取消"}</Tag> : null}
    </div>
  )
}
