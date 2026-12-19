"use client"

import { useMemo, useState } from "react"
import { adminJson } from "./api"
import { Tag } from "./ui"
import { askConfirm, askPrompt, tell } from "./ask"
import type { OrderRow, OrderStaffingRow } from "./helpers"
import { GUESTS_PER_CHEF, MAX_CHEFS, type DispatchPlan, type LintIssue } from "@/lib/dispatch-plan"
import { lintOrderStaffing, orderPaidHeads, planForOrder } from "@/lib/dispatch-plan-order"
import { apprenticeLabel, apprenticesOf, MAX_APPRENTICES, strandedApprentices } from "@/lib/apprentices"

// 派工计划（老板 2026-10-17）：这一单几位师傅、几台灶、站位怎么摆，以及这个数是哪来的——
// 按人头的规则、老板定的、还是答应过客人的。Eileen 10-17 那单短信里答应了两台灶两个站位，
// 订单上 required_staff_count=1、备料单没备注，现场一台灶。计划放在订单上
// （orders.dispatch_plan，lib/dispatch-plan.ts），备料单、日地图和这里读的是同一份；
// lint 拿它对照派了几个人，派对 72 小时内差着就红。

const SOURCE_LABEL: Record<DispatchPlan["source"], string> = { rule: "按人头规则", owner: "老板定的", promise: "答应过客人" }

export function DispatchPlanPanel({
  adminKey,
  order,
  staffing,
  cooksFallback,
  viewerRole,
  onSaved,
}: {
  adminKey: string
  order: OrderRow
  staffing: { cooks: OrderStaffingRow[]; helpers: OrderStaffingRow[] } | null | undefined
  /** Cooks from the list payload while the detail is still loading. */
  cooksFallback: number
  viewerRole: "owner" | "agent" | null
  onSaved: () => Promise<void> | void
}) {
  const plan = useMemo(() => planForOrder(order), [order])
  const heads = orderPaidHeads(order)
  const cooks = staffing ? staffing.cooks.length : cooksFallback
  const helpers = staffing ? staffing.helpers.length : 0
  const lint: LintIssue[] = useMemo(() => lintOrderStaffing(order, { cooks, helpers }), [order, cooks, helpers])
  const [editing, setEditing] = useState(false)
  const [chefs, setChefs] = useState(String(plan.chefs))
  const [grills, setGrills] = useState(String(plan.grills))
  const [stations, setStations] = useState(plan.stations_note ?? "")
  const [busy, setBusy] = useState(false)
  const owner = viewerRole === "owner"
  // 学徒占位（老板 2026-12-18，lib/apprentices.ts）：师傅自己带的人，只写名字和跟谁，不进派工名单。
  const apprentices = useMemo(() => apprenticesOf(order.dispatch_plan), [order.dispatch_plan])
  const cookRows = staffing?.cooks ?? []
  const cookName = (id: string) => cookRows.find((c) => c.staffId.toLowerCase() === id)?.name ?? null
  const stranded = staffing ? strandedApprentices(apprentices, cookRows.map((c) => c.staffId)) : []

  const saveApprentices = async (next: Array<{ name: string; with: string | null }>) => {
    setBusy(true)
    try {
      const r = await adminJson<{ ok: boolean; error?: string }>(adminKey, "/api/admin/chefs", { body: { action: "set_apprentices", order_id: order.id, apprentices: next } })
      if (!r.ok) throw new Error(r.error ?? "没存上")
      await onSaved()
    } catch (e) {
      void tell({ title: "学徒没存上", message: e instanceof Error ? e.message : "出错了" })
    } finally {
      setBusy(false)
    }
  }
  const addApprentice = async () => {
    // 只派了一位师傅就跟他；几位的话不指定（要指定跟谁，在份额页拖单板上那位师傅的格子里加）。
    const withId = cookRows.length === 1 ? cookRows[0].staffId : null
    const name = await askPrompt({
      title: "加学徒",
      message: `${withId ? `跟 ${cookRows[0].name}。` : ""}只是占位：不算人头、不拿工钱、不进结算，系统也不给学徒发短信，工钱师傅自己私下给。名字可以不填。`,
      placeholder: "学徒",
      okLabel: "加上",
    })
    if (name === null) return
    await saveApprentices([...apprentices.map((a) => ({ name: a.name, with: a.with })), { name, with: withId }])
  }
  const removeApprentice = async (index: number) => {
    const a = apprentices[index]
    if (!a) return
    if (!(await askConfirm({ title: "拿掉学徒", message: `${apprenticeLabel(a, cookName)}从这单拿掉。`, okLabel: "拿掉" }))) return
    await saveApprentices(apprentices.filter((_, i) => i !== index).map((x) => ({ name: x.name, with: x.with })))
  }

  const save = async (clear: boolean) => {
    setBusy(true)
    try {
      const body: Record<string, unknown> = { action: "set_dispatch_plan", order_id: order.id }
      if (clear) body.clear = true
      else {
        const c = Number(chefs)
        const g = Number(grills)
        if (!Number.isInteger(c) || c < 1 || c > MAX_CHEFS || !Number.isInteger(g) || g < 1 || g > MAX_CHEFS) throw new Error(`师傅和灶都填 1–${MAX_CHEFS}`)
        body.chefs = c
        body.grills = g
        body.stations_note = stations.trim()
      }
      const r = await adminJson<{ ok: boolean; error?: string }>(adminKey, "/api/admin/chefs", { body })
      if (!r.ok) throw new Error(r.error ?? "没存上")
      setEditing(false)
      await onSaved()
    } catch (e) {
      void tell({ title: "派工计划没存上", message: e instanceof Error ? e.message : "出错了" })
    } finally {
      setBusy(false)
    }
  }

  const promise = plan.promise ?? null
  const strong = plan.chefs > 1 || plan.grills > 1
  return (
    <div style={{ border: "1px solid var(--color-divider)", padding: "8px 10px", display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span>
          <span className="kicker" style={{ marginRight: 8 }}>派工计划</span>
          <strong style={{ fontSize: 15, color: strong ? "var(--color-accent-700)" : undefined }}>
            {plan.chefs} 位师傅 · {plan.grills} 台灶
          </strong>{" "}
          <Tag cls={plan.source === "rule" ? "tag-faint" : "tag-accent"}>{SOURCE_LABEL[plan.source]}</Tag>
          <span style={{ color: "var(--color-neutral-600)" }}> · {heads} 个付费人头</span>
        </span>
        {owner ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing((v) => !v)}>
            {editing ? "收起" : "改计划"}
          </button>
        ) : null}
      </div>
      {plan.stations_note ? <div>站位：{plan.stations_note}</div> : null}
      {apprentices.length || owner ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          <span title="学徒占位：师傅自己带的人，不算人头、不拿工钱、不进结算，系统不发短信">学徒：</span>
          {apprentices.length ? null : <span style={{ color: "var(--color-neutral-600)" }}>没有</span>}
          {apprentices.map((a, i) => (
            <span key={i} className="wb-chip wb-chip-sm" style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
              {apprenticeLabel(a, cookName)}
              {owner ? (
                <button type="button" className="btn btn-ghost btn-sm" style={{ padding: "0 2px", minHeight: 0 }} disabled={busy} title="从这单拿掉" onClick={() => void removeApprentice(i)}>
                  ×
                </button>
              ) : null}
            </span>
          ))}
          {owner && apprentices.length < MAX_APPRENTICES ? (
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void addApprentice()}>
              ＋学徒
            </button>
          ) : null}
        </div>
      ) : null}
      {stranded.length ? (
        <div className="notice" style={{ fontSize: 12.5 }}>
          {stranded.map((a) => a.name).join("、")} 跟的师傅已经不在这单了（换过人）。系统不会自己删：不去就点 × 拿掉，跟新师傅去就在拖单板上新师傅那格重新加。
        </div>
      ) : null}
      {promise ? (
        <div style={{ fontSize: 12, color: "var(--color-neutral-700)" }}>
          答应过客人 {promise.chefs} 位师傅 / {promise.grills} 台灶（{promise.at.slice(0, 10)}
          {promise.via === "email" ? " 邮件" : " 短信"}）：“{promise.text.slice(0, 160)}
          {promise.text.length > 160 ? "…" : ""}”
        </div>
      ) : null}
      {lint.map((x) => (
        <div key={x.code} className={x.severity === "blocking" ? "notice danger" : "notice"} style={{ fontSize: 12.5 }}>
          {x.messageZh}
          {x.severity === "blocking" ? "（派对 72 小时内：发备料单会被拦下）" : ""}
        </div>
      ))}
      {editing ? (
        <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap", paddingTop: 4 }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12 }}>
            师傅
            <input className="input" type="number" min={1} max={MAX_CHEFS} value={chefs} onChange={(e) => setChefs(e.target.value)} style={{ width: 64, padding: "4px 6px" }} />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12 }}>
            灶
            <input className="input" type="number" min={1} max={MAX_CHEFS} value={grills} onChange={(e) => setGrills(e.target.value)} style={{ width: 64, padding: "4px 6px" }} />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12, flex: 1, minWidth: 220 }}>
            站位（印在备料单上）
            <input className="input" value={stations} onChange={(e) => setStations(e.target.value)} placeholder="two U shapes, each chef at an open end, by the pool" style={{ padding: "4px 8px" }} maxLength={200} />
          </label>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void save(false)}>
            {busy ? "保存中…" : "保存"}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void save(true)} title={`回到按人头的规则（${GUESTS_PER_CHEF} 人一位师傅一台灶）`}>
            按规则
          </button>
        </div>
      ) : null}
    </div>
  )
}
