// Is this customer talking with us right now? (owner 2026-12-14, 「按照你的建议改」)
//
// Automated texts were written for a customer nobody is talking to, and they go
// out whether or not someone is. On 2026-12-10 the desk texted Andrew his final
// total at 11:03; at 11:09 the planner texted him "everyone has picked - your
// party menu is complete. Take a look and send it to us when you're ready".
// The next day the 72-hour text asked him to "reply YES if everything's still
// set", though he had phoned to confirm and texted twice two days before. He
// read the pair as a bot that did not know what the person had just said.
//
// So before a canned text goes out, its sender asks this module. While the
// conversation is live the canned text stays home and the event is filed on the
// lead for the desk, which says it once, in the conversation, if it still
// matters. Receipts (the lock confirmation, a link someone asked for) are not
// asked: they answer something the customer just did.
//
// Live means, inside the window (3 hours):
//   - the customer texted us - something more than a tapback, "Thanks" or "Ok"
//     (lib/courtesy-text.ts: the desk does not answer those, so nobody would
//     pass on what was held);
//   - a person texted the customer: an outbound text that is not one of ours
//     signed "Real Hibachi:" and not filed as automatic (template A/B, the
//     72-hour text and the other lead-watch texts);
//   - the customer called us, answered or not; a call still ringing or in
//     progress; a call we made that went 60 s or more. A call of ours nobody
//     picked up is not a conversation: the owner ringing a customer who does
//     not answer would otherwise hold the 24-hour text for as long as he tried.
// Twilio is the record (texts sent from the phone app are written nowhere
// else); when it cannot be read, or not within a few seconds, the answer is
// "not live" and the sender behaves as it always did.
import { notAQuestion } from "@/lib/courtesy-text"
import { callWasMissed } from "@/lib/missed-call"
import { leadOnNumber } from "@/lib/merged-leads"
import { fetchSmsThread, ourSmsNumber, toE164, type SmsMessage } from "@/lib/sms-thread"
import { getSupabaseAdmin } from "@/lib/supabase-admin"

export const LIVE_CONVERSATION_MS = 3 * 3600_000
/** How long a sender waits for the answer before it goes on as it always did (the planner gives up at 12 s). */
export const LIVE_READ_TIMEOUT_MS = 4000

const AUTO_SOURCES = new Set(["lead_watch", "party_contact", "missed_call"])

export const isSignedAutomatic = (body: string) => body.trimStart().startsWith("Real Hibachi:")

export type ConvCall = { sid: string; direction: string | null; status: string; duration: string | number | null; at: string }

export type LiveConversation = {
  live: boolean
  reason: "customer_text" | "our_reply" | "call" | null
  /** When the newest event that made it live happened (ISO). */
  at: string | null
}

const NOT_LIVE: LiveConversation = { live: false, reason: null, at: null }

/**
 * The decision itself, on data already read: the thread with this number, the
 * calls with it, and the SIDs of outbound texts filed as automatic.
 */
export function liveConversationFrom(
  thread: Pick<SmsMessage, "sid" | "direction" | "body" | "at">[],
  calls: ConvCall[],
  autoSids: ReadonlySet<string>,
  nowMs: number,
  windowMs = LIVE_CONVERSATION_MS,
): LiveConversation {
  const inWindow = (iso: string) => {
    const t = Date.parse(iso)
    return Number.isFinite(t) && t <= nowMs + 60_000 && nowMs - t < windowMs
  }
  const hits: Array<{ reason: NonNullable<LiveConversation["reason"]>; at: string }> = []
  for (const m of thread) {
    if (!inWindow(m.at)) continue
    if (m.direction === "inbound") {
      if (!notAQuestion(m.body)) hits.push({ reason: "customer_text", at: m.at })
    } else if (!isSignedAutomatic(m.body) && !autoSids.has(m.sid)) hits.push({ reason: "our_reply", at: m.at })
  }
  for (const c of calls) {
    const ongoing = c.status === "in-progress" || c.status === "ringing" || c.status === "queued"
    const theyCalled = (c.direction ?? "").startsWith("inbound")
    if (ongoing || (inWindow(c.at) && (theyCalled || callConnected(c, null)))) hits.push({ reason: "call", at: c.at })
  }
  if (!hits.length) return NOT_LIVE
  const newest = hits.reduce((a, b) => (Date.parse(b.at) > Date.parse(a.at) ? b : a))
  return { live: true, reason: newest.reason, at: newest.at }
}

/**
 * Did we and the customer actually talk on this call? Strict, because "yes"
 * stops the 72-hour confirmation for good. A call in counts only when its legs
 * could be read and one that picked up ran 30 s or more (lib/missed-call.ts
 * reads the same legs; unreadable is "answered" there, "not proven" here). A
 * call out counts at 60 s or more: under that it is a voicemail greeting or a
 * hang-up. A voicemail that picks up and records a long message still passes.
 */
export function callConnected(call: ConvCall, legs: ConvCall[] | null): boolean {
  if (call.status !== "completed") return false
  if ((call.direction ?? "").startsWith("inbound")) {
    if (!legs || callWasMissed(call, legs)) return false
    return legs.some((l) => l.status === "completed" && (Number(l.duration) || 0) >= 30)
  }
  return (Number(call.duration) || 0) >= 60
}

/** `work`, or `fallback` when it throws or takes longer than `ms`. */
export async function withTimeout<T>(work: Promise<T>, ms: number, fallback: T, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      console.warn(`[live-conversation] ${label} took over ${ms} ms; going on without it`)
      resolve(fallback)
    }, ms)
  })
  try {
    return await Promise.race([work.catch((error) => {
      console.error(`[live-conversation] ${label} failed`, error)
      return fallback
    }), late])
  } finally {
    clearTimeout(timer)
  }
}

// ---------------------------------------------------------------------------
// Reading Twilio and the timeline.

type TwilioCallRow = {
  sid: string
  from: string
  to: string
  direction: string | null
  status: string
  duration: string | null
  start_time: string | null
  date_created: string
}

function twilioAuth(): { sid: string; auth: string } | null {
  const sid = process.env.TWILIO_ACCOUNT_SID
  const token = process.env.TWILIO_AUTH_TOKEN
  if (!sid || !token) return null
  return { sid, auth: Buffer.from(`${sid}:${token}`).toString("base64") }
}

async function listCalls(query: string): Promise<TwilioCallRow[] | null> {
  const t = twilioAuth()
  if (!t) return null
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${t.sid}/Calls.json?${query}&PageSize=50`, {
    headers: { Authorization: `Basic ${t.auth}` },
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  }).catch(() => null)
  if (!res || !res.ok) return null
  const data = (await res.json().catch(() => null)) as { calls?: TwilioCallRow[] } | null
  return data?.calls ?? null
}

const toConvCall = (c: TwilioCallRow): ConvCall => {
  const t = Date.parse(c.start_time || c.date_created || "")
  return { sid: c.sid, direction: c.direction, status: c.status, duration: c.duration, at: Number.isFinite(t) ? new Date(t).toISOString() : "" }
}

/** Calls between our line and this number since `sinceMs` (both directions; legs the line dialed are left out). */
export async function callsWith(phone: string, sinceMs: number): Promise<ConvCall[]> {
  const ours = ourSmsNumber()
  const day = new Date(sinceMs - 86400_000).toISOString().slice(0, 10)
  const [inbound, outbound] = await Promise.all([
    listCalls(`From=${encodeURIComponent(phone)}&To=${encodeURIComponent(ours)}&StartTime%3E=${day}`),
    listCalls(`From=${encodeURIComponent(ours)}&To=${encodeURIComponent(phone)}&StartTime%3E=${day}`),
  ])
  return [...(inbound ?? []), ...(outbound ?? [])]
    .map(toConvCall)
    .filter((c) => Number.isFinite(Date.parse(c.at)) && Date.parse(c.at) >= sinceMs)
}

/** The legs one call into the line dialed; null when they cannot be read. */
export async function callLegs(parentSid: string): Promise<ConvCall[] | null> {
  const rows = await listCalls(`ParentCallSid=${encodeURIComponent(parentSid)}`)
  return rows ? rows.map(toConvCall) : null
}

type TimelineRow = { external_touchpoint_id: string | null; touchpoint_type: string; touchpoint_source: string | null; raw_payload_json: Record<string, unknown> | null }

/**
 * SIDs among `sids` that the lead's timeline files as automatic: template A/B
 * (agent_first_response, sms_sid, auto) and the texts lead-watch logs
 * (sms_outbound, auto: the 72-hour and 24-hour texts, the bill text). Missed-call
 * and planner texts are signed "Real Hibachi:" and need no lookup.
 */
export async function automaticSids(phone: string, sids: string[]): Promise<Set<string>> {
  const out = new Set<string>()
  const supabase = getSupabaseAdmin()
  if (!supabase || !sids.length) return out
  const lead = await leadOnNumber(supabase, phone.replace(/\D/g, "").slice(-10), "id")
  if (!lead) return out
  const { data } = await supabase
    .from("lead_touchpoints")
    .select("external_touchpoint_id, touchpoint_type, touchpoint_source, raw_payload_json")
    .eq("lead_id", lead.leadId)
    .in("touchpoint_type", ["sms_outbound", "agent_first_response"])
    .limit(500)
  for (const r of (data ?? []) as TimelineRow[]) {
    const raw = r.raw_payload_json ?? {}
    const auto = typeof raw.auto === "boolean" ? raw.auto : AUTO_SOURCES.has(String(r.touchpoint_source ?? ""))
    if (!auto) continue
    if (r.touchpoint_type === "agent_first_response" && raw.claimed !== true) continue // a hand reply filed as the first response
    for (const sid of [raw.sms_sid, raw.sid, r.external_touchpoint_id]) if (typeof sid === "string" && sids.includes(sid)) out.add(sid)
  }
  return out
}

/** Is this number in a live conversation with us right now? Unreadable or slow is "not live". */
export async function liveConversation(rawPhone: string, nowMs = Date.now(), windowMs = LIVE_CONVERSATION_MS, timeoutMs = LIVE_READ_TIMEOUT_MS): Promise<LiveConversation> {
  const phone = toE164(rawPhone)
  if (!phone) return NOT_LIVE
  const read = async () => {
    const [thread, calls] = await Promise.all([fetchSmsThread(phone, 30), callsWith(phone, nowMs - windowMs)])
    const recentOut = thread.filter((m) => m.direction === "outbound" && nowMs - Date.parse(m.at) < windowMs).map((m) => m.sid)
    const autoSids = await automaticSids(phone, recentOut)
    return liveConversationFrom(thread, calls, autoSids, nowMs, windowMs)
  }
  return withTimeout(read(), timeoutMs, NOT_LIVE, "liveConversation")
}

/**
 * Did we and this number talk on the phone since `sinceMs` (callConnected)?
 * Unproven - Twilio or the legs unreadable, or too slow - is "no", so the
 * 72-hour text goes out as it always did.
 */
export async function talkedSince(rawPhone: string, sinceMs: number, timeoutMs = LIVE_READ_TIMEOUT_MS): Promise<boolean> {
  const phone = toE164(rawPhone)
  if (!phone) return false
  const read = async () => {
    for (const c of await callsWith(phone, sinceMs)) {
      const inbound = (c.direction ?? "").startsWith("inbound")
      if (inbound && !(c.status === "completed" && (Number(c.duration) || 0) >= 30)) continue // too short to have talked
      if (callConnected(c, inbound ? await callLegs(c.sid) : null)) return true
    }
    return false
  }
  return withTimeout(read(), timeoutMs, false, "talkedSince")
}

/** A short Chinese line for the desk: why the text stayed home. */
export function liveReasonZh(live: LiveConversation, nowMs = Date.now()): string {
  const ago = live.at ? Math.max(0, Math.round((nowMs - Date.parse(live.at)) / 60_000)) : null
  const when = ago === null ? "" : ago < 1 ? "刚刚" : ` ${ago} 分钟前`
  if (live.reason === "customer_text") return `客人${when}发过短信`
  if (live.reason === "our_reply") return `我们${when}人工回过客人`
  if (live.reason === "call") return `${when}和客人通过电话`.trim()
  return "正在聊"
}
