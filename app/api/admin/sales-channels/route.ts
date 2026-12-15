import { type NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { resolveAdminActor } from "@/lib/admin-auth"
import { CHANNEL_STATUSES, NEXT_OWNERS, type SalesChannel, type SalesChannelStats } from "@/lib/sales-channels"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// 全渠道统一在工作台（老板 2026-12-14「要统一在工作台管理上」「无人客服要全渠道跟进」）· 工作台「渠道」页。
//   GET                                                   -> { channels: [{...row, stats}] }，老板和坐席都能看
//   POST { action: "patrol", key, note? }                 -> 客服巡查完这个渠道的收件箱（desk patrol <key>）
//   POST { action: "update", key, status?, next_step?, next_owner?, commission?, inbox?, patrol?, notes?, pages? }
//                                                         -> 改建设进度（只有老板 / 管理员钥匙）
// 表结构和数字口径见 migrations/sales-channels.sql。

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })
const str = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "")

export async function GET(request: NextRequest) {
  const actor = await resolveAdminActor(request)
  if (!actor) return fail("unauthorized", 401)
  const supabase = createServerSupabaseClient()
  if (!supabase) return fail("supabase not configured", 500)
  const [{ data: rows, error }, { data: stats, error: statsError }] = await Promise.all([
    supabase.from("sales_channels").select("*").order("sort"),
    supabase.rpc("rh_sales_channel_stats"),
  ])
  if (error) return fail(error.message, 500)
  const byKey = new Map(((stats ?? []) as Array<SalesChannelStats & { key: string }>).map((s) => [s.key, s]))
  const channels = ((rows ?? []) as SalesChannel[]).map((c) => ({ ...c, stats: byKey.get(c.key) ?? null }))
  return NextResponse.json({ ok: true, channels, statsError: statsError?.message ?? null })
}

export async function POST(request: NextRequest) {
  const actor = await resolveAdminActor(request)
  if (!actor) return fail("unauthorized", 401)
  const supabase = createServerSupabaseClient()
  if (!supabase) return fail("supabase not configured", 500)
  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return fail("invalid json")
  }
  const key = str(body.key, 40)
  if (!key) return fail("key required")
  const { data: existing } = await supabase.from("sales_channels").select("key").eq("key", key).maybeSingle()
  if (!existing) return fail(`no channel ${key}`, 404)
  const now = new Date().toISOString()

  if (body.action === "patrol") {
    const note = str(body.note, 300) || null
    const { error } = await supabase
      .from("sales_channels")
      .update({ last_patrol_at: now, last_patrol_by: actor.alias, last_patrol_note: note })
      .eq("key", key)
    if (error) return fail(error.message, 500)
    return NextResponse.json({ ok: true, key, last_patrol_at: now })
  }

  if (body.action === "update") {
    if (actor.role !== "owner") return fail("只有老板能改渠道进度", 403)
    const patch: Record<string, unknown> = { updated_at: now, updated_by: actor.alias }
    if (body.status !== undefined) {
      if (!CHANNEL_STATUSES.includes(body.status as (typeof CHANNEL_STATUSES)[number])) return fail(`status must be one of ${CHANNEL_STATUSES.join(", ")}`)
      patch.status = body.status
    }
    if (body.next_owner !== undefined) {
      if (body.next_owner !== null && !NEXT_OWNERS.includes(body.next_owner as (typeof NEXT_OWNERS)[number])) return fail(`next_owner must be one of ${NEXT_OWNERS.join(", ")}`)
      patch.next_owner = body.next_owner
    }
    for (const f of ["next_step", "commission", "inbox", "notes"] as const) {
      if (body[f] !== undefined) patch[f] = str(body[f]) || null
    }
    if (typeof body.patrol === "boolean") patch.patrol = body.patrol
    if (body.pages !== undefined) {
      if (!Array.isArray(body.pages)) return fail("pages must be a list")
      patch.pages = body.pages
        .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
        .map((p) => ({ label: str(p.label, 120), ...(str(p.url) ? { url: str(p.url) } : {}), ...(str(p.doc) ? { doc: str(p.doc) } : {}), ...(str(p.status, 20) ? { status: str(p.status, 20) } : {}) }))
        .filter((p) => p.label)
    }
    const { error } = await supabase.from("sales_channels").update(patch).eq("key", key)
    if (error) return fail(error.message, 500)
    return NextResponse.json({ ok: true, key })
  }

  return fail("action must be patrol or update")
}
