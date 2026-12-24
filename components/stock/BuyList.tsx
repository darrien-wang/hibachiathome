"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { useSearchParams } from "next/navigation"
import { zhDate, type CoolerParty } from "@/lib/cooler-sheet"
import { fullAmount, fullLines, fullServings, fullStockDays, fullStockSheetHtml, swapNote } from "@/lib/full-stock-sheet"

// 后勤采购页（/tools/buy?t=…，老板 2026-12-24「有没有一个专门的页面，给后勤人员采购看 他能够随时请求更新」）。
// 选从哪天起、连续几天，列这几天一共要用的全部东西；和工作台「全量单」同一套算法，只写 lb 和 each。
// 点「刷新」按最新订单重算。只有数量，没有客人信息。

type Day = { date: string; parties: CoolerParty[] }
type Resp = { ok: boolean; error?: string; me?: { name: string }; asOf?: string; from?: string; days?: Day[] }

const PT = "America/Los_Angeles"
const todayPT = () => new Date().toLocaleDateString("en-CA", { timeZone: PT })
const md = (ymd: string) => `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`
const clock = (iso: string) => new Date(iso).toLocaleString("zh-CN", { timeZone: PT, month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })

export function BuyList() {
  const sp = useSearchParams()
  const token = (sp.get("t") ?? "").trim()
  const [from, setFrom] = useState(todayPT)
  const [days, setDays] = useState(2)
  const [d, setD] = useState<Resp | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setBusy(true)
    try {
      const q = new URLSearchParams({ from, days: String(days) })
      if (token) q.set("t", token)
      const r = await fetch(`/api/tools/buy?${q}`, { cache: "no-store" })
      const j = (await r.json()) as Resp
      if (!r.ok || !j.ok) throw new Error(j.error ?? `HTTP ${r.status}`)
      setD(j)
      setErr(null)
    } catch (e) {
      setErr(e instanceof Error ? e.message : "打不开")
    } finally {
      setBusy(false)
    }
  }, [from, days, token])

  useEffect(() => {
    void load()
  }, [load])

  const list = useMemo(() => d?.days ?? [], [d])
  const parties = useMemo(() => list.flatMap((x) => x.parties), [list])
  const lines = useMemo(() => fullLines(parties), [parties])
  const unknown = parties.filter((p) => !p.menuKnown).length
  const adults = parties.reduce((n, p) => n + p.adults, 0)
  const kids = parties.reduce((n, p) => n + p.kids, 0)

  const print = () => {
    const html = fullStockSheetHtml(list.map((x) => x.date), parties)
    const w = window.open("", "_blank")
    if (w) {
      w.document.open()
      w.document.write(html)
      w.document.close()
    } else {
      window.location.assign(URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" })))
    }
  }

  return (
    <div style={{ maxWidth: 640, margin: "0 auto", padding: "16px 14px 40px" }}>
      <div style={{ fontSize: 22, fontWeight: 800 }}>采购 · 全量备货</div>
      {d?.me ? <div style={{ fontSize: 13, color: "var(--color-neutral-600)", marginTop: 2 }}>{d.me.name}</div> : null}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 14, background: "#fff", border: "1px solid var(--color-neutral-200, #ddd)", borderRadius: 8, padding: 10 }}>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 15 }}>
          从
          <input type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} style={{ fontSize: 15, padding: "4px 6px" }} />
        </label>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 15 }}>
          连续
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ fontSize: 15, padding: "4px 6px" }}>
            {[1, 2, 3, 4, 5, 6, 7].map((n) => (
              <option key={n} value={n}>
                {n} 天
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void load()}>
          {busy ? "读取中…" : "刷新"}
        </button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={!parties.length} onClick={print}>
          打印
        </button>
      </div>

      {err ? <div style={{ marginTop: 12, padding: 10, border: "2px solid var(--color-danger, #b00)", borderRadius: 8, fontWeight: 700 }}>{err}</div> : null}

      {d?.asOf ? (
        <div style={{ marginTop: 12, fontSize: 14 }}>
          <div style={{ fontWeight: 700 }}>{fullStockDays(list.map((x) => x.date))}</div>
          <div style={{ color: "var(--color-neutral-600)", marginTop: 2 }}>
            按 {clock(d.asOf)} 的订单算 · 共 {parties.length} 场 · {adults} 位大人{kids ? `、${kids} 位小孩` : ""}
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
            {list.map((x) => (
              <span key={x.date} style={{ fontSize: 13, padding: "2px 8px", borderRadius: 999, background: "#fff", border: "1px solid var(--color-neutral-200, #ddd)" }} title={zhDate(x.date)}>
                {md(x.date)} · {x.parties.length} 场
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {unknown ? (
        <div style={{ marginTop: 10, padding: "8px 10px", border: "2px dashed #000", borderRadius: 6, fontWeight: 700 }}>有 {unknown} 场菜还没定，那几场的肉和海鲜没算进去。</div>
      ) : null}

      {d && !err && !parties.length ? <div style={{ marginTop: 16, color: "var(--color-neutral-600)" }}>这几天没有要备的单。</div> : null}

      {lines.map((s) => (
        <div key={s.title} style={{ marginTop: 16 }}>
          <div style={{ fontSize: 15, fontWeight: 800, background: "#000", color: "#fff", padding: "3px 10px", borderRadius: 4 }}>{s.title}</div>
          <div style={{ background: "#fff", borderRadius: 6, marginTop: 4 }}>
            {s.items.map((i) => {
              const n = fullServings(i)
              return (
                <div key={`${i.group}:${i.id}:${i.label}`} style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", padding: "8px 10px", borderBottom: "1px solid #eee" }}>
                  <div>
                    <div style={{ fontSize: 16, fontWeight: 700 }}>{i.label}</div>
                    {i.group === "custom" && i.alt ? <div style={{ fontSize: 12, color: "#555" }}>{i.alt}</div> : n !== null ? <div style={{ fontSize: 12, color: "#555" }}>够 {n} 份</div> : null}
                  </div>
                  <div style={{ fontSize: 18, fontWeight: 800, whiteSpace: "nowrap" }}>{fullAmount(i)}</div>
                </div>
              )
            })}
          </div>
          {swapNote(s.items) ? <div style={{ marginTop: 4, padding: "6px 10px", border: "2px dashed #000", borderRadius: 6, fontSize: 14, fontWeight: 700 }}>{swapNote(s.items)}</div> : null}
        </div>
      ))}

      {parties.length ? <div style={{ marginTop: 16, fontSize: 13, color: "var(--color-neutral-600)" }}>只写要多少，冰箱里有多少自己减。订单改了点「刷新」。</div> : null}
    </div>
  )
}
