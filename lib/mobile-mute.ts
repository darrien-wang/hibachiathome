import type { SupabaseClient } from "@supabase/supabase-js"
import { computeInbox, leadPerPhone, type InboxEvent } from "@/lib/inbox"
import { phoneDigits10 } from "@/lib/staff-phones"

// 不再提醒 (owner 2026-12-19): a third button on the App's reminders, next to 稍后 15 分钟. The snooze is the
// App's own business - it remembers the time on the phone and asks nobody. This one, for a 客服没回 item
// (the safety net in lib/owner-asks.ts), is the same 「不用回」 the desk marks:
//   - someone's messages on a lead: `desk ack <leadId>` (PATCH /api/admin/leads, ack_replies) - acked_until
//     moves to now, so the desk's inbox and the phone both count what came in up to now as handled, and the
//     next message rings again;
//   - a chef's text: `desk ack <his number>` (POST /api/admin/chefs, ack_text) - chef:ack:<number>.
// A 需要你回复 ask is not marked here: only the App rings for it, so the App mutes it on the phone and the
// desk keeps the question open until the owner answers in chat (`desk ask --done`). Anything the workbench
// has no 「不用回」 for (a held order change, a number with no lead at all) is muted on the phone only too.
//
// Only what is still open is marked. The event is looked up again by its key in a fresh inbox: when the
// customer has written since the phone last looked, the key has moved on and nothing is written, so a
// message the owner has not seen is never swept under the watermark.

export const ACK_NOTE = "标记「不用回」：到此为止的消息都不需要回复（新消息会重新提醒）"
const APP_NOTE = `${ACK_NOTE}（手机上点的「不再提醒」）`

/** Kinds that are someone's messages on a lead: their 「不用回」 is the lead's acked_until (lib/lead-hold.ts loadQuiet, lib/inbox.ts, lib/reply-audit.ts). */
const LEAD_KINDS = new Set<InboxEvent["kind"]>(["lead", "call", "sms", "email", "form", "audit"])

export type MuteResult =
  /** acked_until set on this lead, as `desk ack <leadId>` sets it */
  | { ok: true; done: "lead"; leadId: string; ackedUntil: string }
  /** this chef's texts up to now are handled, as `desk ack <his number>` marks them */
  | { ok: true; done: "chef"; ackedUntil: string }
  /** not open any more (answered, marked, or something newer came in): nothing written */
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
  const at = new Date(now).toISOString()

  if (e.kind === "chef") {
    const digits = phoneDigits10(e.phone)
    if (!digits) return { ok: true, done: "phone_only" }
    const { error } = await supabase.from("lead_watch_notified").upsert({ key: `chef:ack:${digits}`, kind: "chef", notified_at: at }, { onConflict: "key" })
    if (error) throw new Error(error.message)
    return { ok: true, done: "chef", ackedUntil: at }
  }

  if (!LEAD_KINDS.has(e.kind)) return { ok: true, done: "phone_only" }
  // A text from a number whose lead is older than the inbox's 90-day name lookup: the desk's card finds it by number.
  const leadId = e.leadId ?? (await liveLeadOn(supabase, e.phone))
  if (!leadId) return { ok: true, done: "phone_only" }
  const { error } = await supabase.from("leads").update({ acked_until: at, updated_at: at }).eq("id", leadId)
  if (error) throw new Error(error.message)
  // The timeline note ack_replies files, saying where it came from.
  await supabase.from("lead_touchpoints").insert({
    lead_id: leadId,
    touchpoint_type: "agent_note",
    touchpoint_source: "admin_dashboard",
    raw_payload_json: { note: APP_NOTE, actor, via: "app" },
  })
  return { ok: true, done: "lead", leadId, ackedUntil: at }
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
