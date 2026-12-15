"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { adminJson } from "./api"
import { askPrompt, tell } from "./ask"
import { money0, relativeTime } from "./helpers"
import { Chip, Tag } from "./ui"
import {
  CHANNEL_STATUSES,
  KIND_LABELS,
  KIND_ORDER,
  NEXT_OWNERS,
  OWNER_LABELS,
  PATROL_STALE_MS,
  STATUS_LABELS,
  hasNumbers,
  type ChannelStatus,
  type SalesChannelRow,
} from "@/lib/sales-channels"

// 全渠道建设进度 + 客服跟进（老板 2026-12-14「要统一在工作台管理上」「无人客服要全渠道跟进」）。
// 每个渠道一行：建到哪一步、下一步谁做、页面在哪、客服多久前巡查过收件箱、有没有客人在等回、
// 近 60 天来了多少线索和订单。数字口径见 migrations/sales-channels.sql。

type Resp = { ok: boolean; channels: SalesChannelRow[]; statsError: string | null }
type Filter = "active" | "live" | "building" | "all"

const STATUS_CLS: Record<ChannelStatus, string> = {
  live: "tag-ink",
  review: "tag-accent",
  draft: "tag-outline",
  building: "tag-outline",
  applied: "tag-outline",
  inquiry: "tag-outline",
  owner_todo: "tag-accent",
  paused: "tag-faint",
  declined: "tag-faint",
  planned: "tag-faint",
}
const IN_PROGRESS = new Set<ChannelStatus>(["review", "draft", "building", "applied", "inquiry", "owner_todo"])
const DONE_WITH = new Set<ChannelStatus>(["declined", "planned", "paused"])

export default function ChannelsTab({ adminKey, isMobile, isOwner, initial }: { adminKey: string; isMobile: boolean; isOwner: boolean; initial?: Resp }) {
  const [d, setD] = useState<Resp | null>(initial ?? null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>("active")
  const now = Date.now()

  const load = useCallback(async () => {
    try {
      setD(await adminJson<Resp>(adminKey, "/api/admin/sales-channels"))
      setErr(null)
    } catch (e) {
      setErr(e instanceof Error ? e.message : "读不出来")
    }
  }, [adminKey])
  useEffect(() => {
    void load()
  }, [load])

  const post = async (key: string, body: Record<string, unknown>) => {
    setBusy(key)
    try {
      await adminJson(adminKey, "/api/admin/sales-channels", { body: { key, ...body } })
    } catch (e) {
      void tell({ title: "没成功", message: e instanceof Error ? e.message : "出错了" })
    } finally {
      await load()
      setBusy(null)
    }
  }

  const rows = d?.channels ?? []
  const counts = useMemo(() => {
    const c = { live: 0, building: 0, owner: 0, waiting: 0, stale: 0 }
    for (const r of rows) {
      if (r.status === "live") c.live++
      if (IN_PROGRESS.has(r.status)) c.building++
      if (r.next_owner === "owner" && !DONE_WITH.has(r.status)) c.owner++
      c.waiting += r.stats?.waiting ?? 0
      if (r.status === "live" && r.patrol && patrolStale(r, now)) c.stale++
    }
    return c
  }, [rows, now])

  const shown = rows.filter((r) =>
    filter === "all" ? true : filter === "live" ? r.status === "live" : filter === "building" ? IN_PROGRESS.has(r.status) : !DONE_WITH.has(r.status),
  )
  const groups = KIND_ORDER.map((k) => [k, shown.filter((r) => r.kind === k)] as const).filter(([, list]) => list.length > 0)
  const ownerTodos = rows.filter((r) => r.next_owner === "owner" && !DONE_WITH.has(r.status))

  if (err && !d) return <div className="notice danger">{err}</div>
  if (!d) return <div className="empty">读取中…</div>

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <Chip active={filter === "active"} onClick={() => setFilter("active")}>在做的</Chip>
        <Chip active={filter === "live"} onClick={() => setFilter("live")}>在线 {counts.live}</Chip>
        <Chip active={filter === "building"} onClick={() => setFilter("building")}>在搭 {counts.building}</Chip>
        <Chip active={filter === "all"} onClick={() => setFilter("all")}>全部 {rows.length}</Chip>
        <span style={{ flex: 1 }} />
        {counts.waiting ? <Tag cls="tag-accent">平台上 {counts.waiting} 位客人在等回</Tag> : <Tag cls="tag-faint">平台上没有客人在等回</Tag>}
        {counts.stale ? <Tag cls="tag-accent">{counts.stale} 个收件箱超过 75 分钟没巡查</Tag> : null}
      </div>

      {ownerTodos.length ? (
        <div className="notice" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <strong>等老板操作（{ownerTodos.length}）</strong>
          {ownerTodos.map((r) => (
            <div key={r.key} style={{ fontSize: 13 }}>
              · {r.label}：{r.next_step ?? "—"}
            </div>
          ))}
        </div>
      ) : null}

      {d.statsError ? <div className="notice danger">数字没算出来：{d.statsError}</div> : null}

      {groups.map(([kind, list]) => (
        <section key={kind} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <h6 style={{ margin: 0 }}>{KIND_LABELS[kind] ?? kind}</h6>
          {list.map((r) => (
            <ChannelCard key={r.key} r={r} now={now} isMobile={isMobile} isOwner={isOwner} busy={busy === r.key} post={post} />
          ))}
        </section>
      ))}

      <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>
        线索、订单按「从哪来的」算（订单不含取消），金额是报价总额。电话、短信、邮件只是客人联系我们的方式，不单独算数。
        客服每 30 分钟巡查一次打勾「巡查」的收件箱，巡查完记一笔（desk patrol）。
      </div>
    </div>
  )
}

function patrolStale(r: SalesChannelRow, now: number): boolean {
  return !r.last_patrol_at || now - new Date(r.last_patrol_at).getTime() > PATROL_STALE_MS
}

function ChannelCard({
  r,
  now,
  isMobile,
  isOwner,
  busy,
  post,
}: {
  r: SalesChannelRow
  now: number
  isMobile: boolean
  isOwner: boolean
  busy: boolean
  post: (key: string, body: Record<string, unknown>) => Promise<void>
}) {
  const s = r.stats
  const stale = r.status === "live" && r.patrol && patrolStale(r, now)
  const editStep = async () => {
    const v = await askPrompt({ title: `${r.label} · 下一步`, message: "写下一步要做什么（留空就清掉）", defaultValue: r.next_step ?? "" })
    if (v === null) return
    await post(r.key, { action: "update", next_step: v })
  }
  return (
    <div className="card" style={{ opacity: DONE_WITH.has(r.status) ? 0.7 : 1 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <strong style={{ fontSize: 15 }}>{r.label}</strong>
        {isOwner ? (
          <select
            className="input"
            style={{ width: "auto", padding: "2px 6px", fontSize: 12 }}
            value={r.status}
            disabled={busy}
            onChange={(e) => void post(r.key, { action: "update", status: e.target.value })}
          >
            {CHANNEL_STATUSES.map((st) => (
              <option key={st} value={st}>
                {STATUS_LABELS[st]}
              </option>
            ))}
          </select>
        ) : (
          <Tag cls={STATUS_CLS[r.status]}>{STATUS_LABELS[r.status]}</Tag>
        )}
        {r.commission ? <Tag cls="tag-faint">抽成 {r.commission}</Tag> : null}
        {s && s.waiting > 0 ? <Tag cls="tag-accent">{s.waiting} 位客人在等回</Tag> : null}
      </div>

      {r.next_step || isOwner ? (
        <div style={{ fontSize: 13, display: "flex", gap: 6, alignItems: "baseline", flexWrap: "wrap" }}>
          <span style={{ color: "var(--color-neutral-600)" }}>下一步</span>
          <span>{r.next_step ?? "—"}</span>
          {r.next_owner ? <Tag cls={r.next_owner === "owner" ? "tag-accent" : "tag-neutral"}>{OWNER_LABELS[r.next_owner]}</Tag> : null}
          {isOwner ? (
            <>
              <select
                className="input"
                style={{ width: "auto", padding: "1px 4px", fontSize: 11 }}
                value={r.next_owner ?? ""}
                disabled={busy}
                onChange={(e) => void post(r.key, { action: "update", next_owner: e.target.value || null })}
                aria-label="谁来做"
              >
                <option value="">谁来做</option>
                {NEXT_OWNERS.map((o) => (
                  <option key={o} value={o}>
                    {OWNER_LABELS[o]}
                  </option>
                ))}
              </select>
              <button type="button" className="wb-chip wb-chip-sm" disabled={busy} onClick={() => void editStep()}>
                改
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {r.pages.length ? (
        <div style={{ fontSize: 13, display: "flex", gap: 10, flexWrap: "wrap" }}>
          {r.pages.map((p, i) =>
            p.url ? (
              <a key={i} href={p.url} target="_blank" rel="noreferrer" style={{ color: "var(--color-accent-700)" }}>
                {p.label}
                {p.status && p.status !== r.status ? `（${STATUS_LABELS[p.status as ChannelStatus] ?? p.status}）` : ""}
              </a>
            ) : (
              <span key={i} title={p.doc} style={{ color: "var(--color-neutral-600)" }}>
                {p.label}：{p.doc}
              </span>
            ),
          )}
        </div>
      ) : null}

      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "minmax(0,1fr) minmax(0,1fr)", gap: 8, fontSize: 13 }}>
        <div>
          <div style={{ color: "var(--color-neutral-600)", fontSize: 11 }}>客服跟进</div>
          {r.inbox ? <div>{r.inbox}</div> : <div style={{ color: "var(--color-neutral-600)" }}>{r.status === "live" ? "—" : "上线后客服加进巡查"}</div>}
          {r.patrol ? (
            <div style={{ color: stale ? "var(--color-accent-700)" : undefined }}>
              巡查：{r.last_patrol_at ? `${relativeTime(r.last_patrol_at, now)}（${r.last_patrol_by ?? "?"}）` : "还没记过"}
              {r.last_patrol_note ? ` · ${r.last_patrol_note}` : ""}
            </div>
          ) : null}
          {s && (s.last_in_at || s.last_out_at) ? (
            <div style={{ color: "var(--color-neutral-600)" }}>
              客人最近一条 {relativeTime(s.last_in_at, now)} · 我们最近一条 {relativeTime(s.last_out_at, now)}
            </div>
          ) : null}
          {isOwner && r.status === "live" ? (
            <label className="check" style={{ marginTop: 4 }}>
              <input type="checkbox" checked={r.patrol} disabled={busy} onChange={(e) => void post(r.key, { action: "update", patrol: e.target.checked })} />
              客服每 30 分钟巡查
            </label>
          ) : null}
        </div>
        <div>
          <div style={{ color: "var(--color-neutral-600)", fontSize: 11 }}>近 60 天（括号里是近 30 天）</div>
          {s && hasNumbers(r) ? (
            <div style={{ fontVariantNumeric: "tabular-nums" }}>
              线索 {s.leads_60}（{s.leads_30}）· 订单 {s.orders_60}（{s.orders_30}）· {s.adults_60} 位成人 · {money0(s.quoted_60_cents)}
            </div>
          ) : (
            <div style={{ color: "var(--color-neutral-600)" }}>—</div>
          )}
          {r.notes ? <div style={{ color: "var(--color-neutral-600)" }}>{r.notes}</div> : null}
        </div>
      </div>
    </div>
  )
}
