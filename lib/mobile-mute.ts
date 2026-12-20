import type { SupabaseClient } from "@supabase/supabase-js"
import { computeInbox, leadPerPhone, type InboxEvent } from "@/lib/inbox"
import { phoneDigits10 } from "@/lib/staff-phones"

// 不再提醒 (owner 2026-12-19): a third button on the App's reminders, next to 稍后 15 分钟. The snooze is the
// App's own business - it remembers the time on the phone and asks nobody. This one, for a 客服没回 item
// (the safety net in lib/owner-asks.ts), is the desk's 「不用回」 watermark:
//   - someone's messages on a lead: leads.acked_until, the one `desk ack <leadId>` moves (PATCH
//     /api/admin/leads, ack_replies);
//   - a chef's text: chef:ack:<number>, as `desk ack <his number>` marks it (POST /api/admin/chefs, ack_text).
// A 需要你回复 ask is not marked here: only the App rings for it, so the App mutes it on the phone and the
// desk keeps the question open until the owner answers in chat (`desk ask --done`). Anything the workbench
// has no 「不用回」 for (a held order change, a number with no lead at all) is muted on the phone only too.
//
// The watermark goes to the reminder's own message, never to the moment of the tap (2026-12-20, Codex
// DESK-03). `desk ack` may say "up to now" because the person typing it has just read the whole thread; the
// phone has only seen one reminder, maybe 49 minutes old. A lead has one reminder per kind - its new
// inquiry, a call, an email, a text - each with its own key, so a tap on the old inquiry found its key
// still valid while a text sat in the 2-minute grace window, and "up to now" swept that text under. So:
//   - the event is looked up again by its key in a fresh inbox; gone (answered, marked, moved on) = no write;
//   - the mark is that event's own time (`at`): its message is handled, everything after it still rings;
//   - a mark only ever moves forward: a late or interleaved tap on an older reminder never pulls back a
//     newer one (raiseAckedUntil / raiseChefMark).

/** What the desk's ack_replies files on the timeline (app/api/admin/leads/route.ts): "up to now". */
export const ACK_NOTE = "标记「不用回」：到此为止的消息都不需要回复（新消息会重新提醒）"

/** The phone's note says both times: which message it is handled up to, and when the tap was. */
export function appNote(markAt: string, tappedAt: string): string {
  return `标记「不用回」：处理到 ${pacific(markAt)} 那条为止（手机上 ${pacific(tappedAt)} 点的「不再提醒」；之后来的消息照常提醒）`
}

const pacific = (iso: string) =>
  new Date(Date.parse(iso)).toLocaleString("zh-CN", { timeZone: "America/Los_Angeles", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })

/** Kinds that are someone's messages on a lead: their 「不用回」 is the lead's acked_until (lib/lead-hold.ts loadQuiet, lib/inbox.ts, lib/reply-audit.ts). */
const LEAD_KINDS = new Set<InboxEvent["kind"]>(["lead", "call", "sms", "email", "form", "audit"])

export type MuteResult =
  /** acked_until on this lead moved up to the reminder's own message (the desk's 「不用回」 watermark) */
  | { ok: true; done: "lead"; leadId: string; ackedUntil: string }
  /** this chef's texts up to the reminder's one are handled (chef:ack:<number>, as `desk ack <his number>` marks them) */
  | { ok: true; done: "chef"; ackedUntil: string }
  /** not open any more (answered, marked this far already, or something newer came in): nothing written */
  | { ok: true; done: "gone" }
  /** nothing on the workbench to mark: the phone keeps it quiet by itself */
  | { ok: true; done: "phone_only" }

export async function muteMobileEvent(supabase: SupabaseClient, key: string, actor: string, now = Date.now()): Promise<MuteResult> {
  if (key.startsWith("owner_ask:")) return { ok: true, done: "phone_only" }
  // The phone's own list (texts still inside the grace window left out), but Twilio read fresh instead of
  // from the 60-second cache: a text that came in a moment ago must move the key on, not be marked with the rest.
  const { events } = await computeInbox(supabase, now, { noCache: true })
  const e = events.find((x) => x.key === key)
  if (!e) return { ok: true, done: "gone" }
  const mark = markOf(e.at)
  if (!mark) return { ok: true, done: "phone_only" }

  if (e.kind === "chef") {
    const digits = phoneDigits10(e.phone)
    if (!digits) return { ok: true, done: "phone_only" }
    if (!(await raiseChefMark(supabase, digits, mark))) return { ok: true, done: "gone" }
    return { ok: true, done: "chef", ackedUntil: mark }
  }

  if (!LEAD_KINDS.has(e.kind)) return { ok: true, done: "phone_only" }
  // A text from a number whose lead is older than the inbox's 90-day name lookup: the desk's card finds it by number.
  const leadId = e.leadId ?? (await liveLeadOn(supabase, e.phone))
  if (!leadId) return { ok: true, done: "phone_only" }
  if (!(await raiseAckedUntil(supabase, leadId, mark, now))) return { ok: true, done: "gone" }
  const tappedAt = new Date(now).toISOString()
  // The timeline note, telling the tap apart from how far it marked.
  await supabase.from("lead_touchpoints").insert({
    lead_id: leadId,
    touchpoint_type: "agent_note",
    touchpoint_source: "admin_dashboard",
    raw_payload_json: { note: appNote(mark, tappedAt), actor, via: "app", acked_until: mark, tapped_at: tappedAt, event_kind: e.kind },
  })
  return { ok: true, done: "lead", leadId, ackedUntil: mark }
}

/**
 * The event's own time as the watermark. An ISO time is kept as written: the database's microseconds
 * (a lead's created_at) must not round down below the row they belong to.
 */
function markOf(at: string): string | null {
  const ms = Date.parse(at)
  if (!Number.isFinite(ms)) return null
  return /^\d{4}-\d{2}-\d{2}T/.test(at) ? at : new Date(ms).toISOString()
}

/**
 * Move a lead's acked_until up to `mark`, never back. Compare-and-set on the value read, so two taps
 * landing together cannot pull a newer mark back either; false = it already reached that far.
 */
export async function raiseAckedUntil(supabase: SupabaseClient, leadId: string, mark: string, now = Date.now()): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: row, error: readError } = await supabase.from("leads").select("id, acked_until").eq("id", leadId).maybeSingle()
    if (readError) throw new Error(readError.message)
    if (!row) return false
    const current = (row as { acked_until: string | null }).acked_until
    if (current && Date.parse(current) >= Date.parse(mark)) return false
    const base = supabase.from("leads").update({ acked_until: mark, updated_at: new Date(now).toISOString() }).eq("id", leadId)
    const guarded = current ? base.eq("acked_until", current) : base.is("acked_until", null)
    const { data: moved, error } = await guarded.select("id")
    if (error) throw new Error(error.message)
    if ((moved ?? []).length) return true
  }
  return false
}

/**
 * The same for a chef's chef:ack:<number> mark: forward only, and compare-and-set too. A row that is there
 * is moved only from the value read; a first mark is inserted only if nobody inserted one meanwhile (a
 * unique-key clash is read again, never overwritten). False = it already reached that far.
 */
export async function raiseChefMark(supabase: SupabaseClient, digits: string, mark: string): Promise<boolean> {
  const key = `chef:ack:${digits}`
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: row, error: readError } = await supabase.from("lead_watch_notified").select("key, notified_at").eq("key", key).maybeSingle()
    if (readError) throw new Error(readError.message)
    const current = (row as { notified_at: string | null } | null)?.notified_at ?? null
    if (current && Date.parse(current) >= Date.parse(mark)) return false
    if (!row) {
      const { error } = await supabase.from("lead_watch_notified").insert({ key, kind: "chef", notified_at: mark })
      if (!error) return true
      if ((error as { code?: string }).code !== "23505") throw new Error(error.message)
      continue
    }
    const base = supabase.from("lead_watch_notified").update({ notified_at: mark }).eq("key", key)
    const guarded = current ? base.eq("notified_at", current) : base.is("notified_at", null)
    const { data: moved, error } = await guarded.select("key")
    if (error) throw new Error(error.message)
    if ((moved ?? []).length) return true
  }
  return false
}

/** The live lead on a number, any age: the one a merged row went into wins over the hidden row (lib/inbox.ts leadPerPhone). */
async function liveLeadOn(supabase: SupabaseClient, phone: string | null | undefined): Promise<string | null> {
  const digits = phoneDigits10(phone)
  if (!digits) return null
  const { data } = await supabase
    .from("leads")
    .select("id, normalized_phone, merged_into, created_at")
    .eq("normalized_phone", digits)
    .order("created_at", { ascending: false })
    .limit(20)
  const rows = (data ?? []) as Array<{ id: string; normalized_phone: string | null; merged_into: string | null }>
  return leadPerPhone(rows, (r) => r.normalized_phone).get(digits)?.id ?? null
}
