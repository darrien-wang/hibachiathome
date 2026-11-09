import { after, type NextRequest, NextResponse } from "next/server"
import { CALL_TRANSCRIPT_PREFIX, callSummaryNote, summarizeCallTranscript } from "@/lib/call-summary"
import { resolveAdminActor, publicActor, type AdminActor } from "@/lib/admin-auth"
import { createServerSupabaseClient } from "@/lib/supabase"
import { upsertLeadFromContact } from "@/lib/leads"
import { leadOnNumber } from "@/lib/merged-leads"
import { isStaffNumber, loadStaffDigits, phoneDigits10 } from "@/lib/staff-phones"
import { fetchLastByPeer, toE164 } from "@/lib/sms-thread"
import { HEARD_CHANNELS, HEARD_LABELS, classifyHeard, isHeardChannel } from "@/lib/heard-from"
import { describeChefPayRule, normalizeChefPayRule } from "@/lib/chef-pay"
import { payloadColumns, payloadFrom } from "@/lib/payload-select"
import { CHANNEL_IN, CHANNEL_LABELS, CHANNEL_OUT, channelMessageKey, isMessageChannel } from "@/lib/channel-messages"
import { followMerges } from "@/lib/lead-merge-chain"

export const dynamic = "force-dynamic"

const FIRST_RESPONSE_TYPE = "agent_first_response"
const STATUS_CHANGE_TYPE = "agent_status_change"
const EDIT_TYPE = "agent_edit"
const NOTE_TYPE = "agent_note"
const MERGE_TYPE = "agent_merge"
const ALLOWED_STATUSES = ["new", "qualified", "disqualified", "won", "lost"] as const
// The message channels (lib/channel-messages) plus the ways a lead reaches us in person.
const MANUAL_CHANNELS = [...(Object.keys(CHANNEL_LABELS) as Array<keyof typeof CHANNEL_LABELS>), "phone", "sms", "wechat", "walk_in", "referral", "other"] as const
const EDITABLE_FIELDS = ["full_name", "phone", "email", "city_or_zip", "guest_count"] as const
const LEAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Actor = AdminActor

// Owner key, agent keys and SMS-login sessions all resolve through lib/admin-auth.
const resolveActor = (request: NextRequest) => resolveAdminActor(request)

async function logEvent(
  supabase: ReturnType<typeof createServerSupabaseClient>,
  leadId: string,
  type: string,
  actor: Actor,
  payload: Record<string, unknown> = {}
) {
  const { error } = await supabase.from("lead_touchpoints").insert({
    lead_id: leadId,
    touchpoint_type: type,
    touchpoint_source: "admin_dashboard",
    raw_payload_json: { ...payload, actor: actor.alias },
  })
  return error
}

export async function GET(request: NextRequest) {
  const actor = await resolveActor(request)
  if (!actor) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  }

  const supabase = createServerSupabaseClient()
  if (!supabase) return NextResponse.json({ error: "supabase not configured" }, { status: 500 })

  // Detail mode: full event history for one lead (the audit trail view).
  const detailId = request.nextUrl.searchParams.get("detail")
  if (detailId) {
    const { data: events, error } = await supabase
      .from("lead_touchpoints")
      .select("touchpoint_type, touchpoint_source, occurred_at, raw_payload_json")
      .eq("lead_id", detailId)
      .order("occurred_at", { ascending: false })
      .limit(50)
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    return NextResponse.json({ events: events ?? [] })
  }

  const limit = Math.min(Number.parseInt(request.nextUrl.searchParams.get("limit") ?? "100", 10) || 100, 300)

  // Single-lead mode: ?id=<uuid> answers that lead alone, enriched like a list row.
  // The workbench asks for it when a link names a lead older than the newest
  // `limit` it lists (an SMS alert, a notification, an order, a search hit):
  // on 2026-11-08 a customer's complaint had 305 newer leads and the owner's app
  // said 找不到这条线索. A merged lead answers with the lead it went into.
  const askedId = request.nextUrl.searchParams.get("id")
  if (askedId !== null && !LEAD_ID.test(askedId)) {
    return NextResponse.json({ error: "id must be a lead id" }, { status: 400 })
  }
  const oneId = askedId
    ? await followMerges(askedId, async (id) => {
        const { data, error } = await supabase.from("leads").select("merged_into").eq("id", id).maybeSingle()
        // No merged_into column yet (see the list query below): nothing to follow.
        return error ? null : ((data as { merged_into?: string | null } | null)?.merged_into ?? null)
      })
    : null

  const LIST_COLUMNS =
    "id, created_at, full_name, phone, email, status, lead_source, lead_channel, lead_type, city_or_zip, guest_count, adult_count, child_count, little_count, latest_message, utm_source, utm_medium, utm_campaign, utm_term, gclid, referral_code, hear_about_us, touchpoint_count, last_seen_at, hold_until, hold_set_at, acked_until"

  // merged_into arrives with add-lead-merge-fields.sql. Until that migration is
  // applied the column does not exist, and filtering on it would 500 the whole
  // workbench — so fall back to the unfiltered query instead of going down.
  let { data: leads, error } = oneId
    ? await supabase.from("leads").select(LIST_COLUMNS).eq("id", oneId).limit(1)
    : await supabase
        .from("leads")
        .select(LIST_COLUMNS)
        .is("merged_into", null)
        .order("created_at", { ascending: false })
        .limit(limit)
  if (error?.code === "42703" && !oneId) {
    ;({ data: leads, error } = await supabase
      .from("leads")
      .select(LIST_COLUMNS)
      .order("created_at", { ascending: false })
      .limit(limit))
  }
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const ids = (leads ?? []).map((l) => l.id)
  const responses: Record<string, string> = {}
  if (ids.length > 0) {
    const { data: events } = await supabase
      .from("lead_touchpoints")
      .select("lead_id, occurred_at")
      .eq("touchpoint_type", FIRST_RESPONSE_TYPE)
      .in("lead_id", ids)
      .order("occurred_at", { ascending: true })
    for (const ev of events ?? []) {
      if (!responses[ev.lead_id]) responses[ev.lead_id] = ev.occurred_at
    }
  }

  // Who spoke last. The workbench sorts "客人等回复" to the top from this:
  // the latest thing the customer did vs. the latest thing we did, plus the
  // party date they typed into a form, so the list can show "想订 10/3".
  // The timeline alone is not enough - replies sent outside the workbench
  // never wrote a line - so the Twilio thread (the complete record) is
  // merged in below. The automated landing quote is OUR message: it counts
  // as outbound for timing but is labelled "auto" so a lead that only ever
  // got the robot's price still reads as needing a human.
  const INBOUND_TYPES = ["sms_inbound", "call_inbound", "landing_contact", "contact_form", "contact_intent", "quote_book_online", "manual_entry", "planner_unlock", CHANNEL_IN]
  const AUTO_TYPES = ["landing_quote_text"]
  const OUTBOUND_TYPES = ["sms_outbound", FIRST_RESPONSE_TYPE, "sms_failed", CHANNEL_OUT]
  const HINT_KEYS = ["eventDate", "event_date", "partyDate", "date"] as const
  const lastInbound: Record<string, string> = {}
  const lastOutbound: Record<string, string> = {}
  const lastPersonal: Record<string, string> = {}
  const lastAuto: Record<string, string> = {}
  const eventHint: Record<string, string> = {}
  if (ids.length > 0) {
    const { data: recent } = await supabase
      .from("lead_touchpoints")
      // Only the date keys - the whole payload, 3,000 rows a load, was most of
      // the egress that got the project stopped on 2026-10-13 (lib/payload-select.ts).
      .select(`lead_id, touchpoint_type, occurred_at, ${payloadColumns(HINT_KEYS)}`)
      .in("lead_id", ids)
      .in("touchpoint_type", [...INBOUND_TYPES, ...AUTO_TYPES, ...OUTBOUND_TYPES])
      .order("occurred_at", { ascending: false })
      .limit(3000)
    for (const ev of (recent ?? []) as unknown as Array<Record<string, unknown> & { lead_id: string; touchpoint_type: string; occurred_at: string }>) {
      const t = String(ev.touchpoint_type)
      if (INBOUND_TYPES.includes(t)) {
        if (!lastInbound[ev.lead_id]) lastInbound[ev.lead_id] = ev.occurred_at
        if (!eventHint[ev.lead_id]) {
          const p = payloadFrom(ev, HINT_KEYS)
          const d = p.eventDate ?? p.event_date ?? p.partyDate ?? p.date
          if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}/.test(d)) eventHint[ev.lead_id] = d.slice(0, 10)
        }
      } else if (AUTO_TYPES.includes(t)) {
        if (!lastAuto[ev.lead_id]) lastAuto[ev.lead_id] = ev.occurred_at
        if (!lastOutbound[ev.lead_id]) lastOutbound[ev.lead_id] = ev.occurred_at
        if (!eventHint[ev.lead_id]) {
          const p = payloadFrom(ev, HINT_KEYS)
          const d = p.eventDate ?? p.event_date
          if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}/.test(d)) eventHint[ev.lead_id] = d.slice(0, 10)
        }
      } else {
        if (!lastOutbound[ev.lead_id]) lastOutbound[ev.lead_id] = ev.occurred_at
        if (!lastPersonal[ev.lead_id] && t !== "sms_failed") lastPersonal[ev.lead_id] = ev.occurred_at
      }
    }
  }
  // Twilio: newest inbound / outbound per number, whoever sent it.
  const isAutoText = (body: string) => body.trimStart().startsWith("Real Hibachi:")
  const twilio = await fetchLastByPeer().catch(() => new Map())
  const lastPreview: Record<string, { speaker: "customer" | "us" | "auto"; body: string; at: string }> = {}
  for (const l of leads ?? []) {
    const peer = toE164(l.phone)
    const tw = peer ? twilio.get(peer) : undefined
    if (tw) {
      if (tw.lastInAt && (!lastInbound[l.id] || tw.lastInAt > lastInbound[l.id])) lastInbound[l.id] = tw.lastInAt
      if (tw.lastOutAt && (!lastOutbound[l.id] || tw.lastOutAt > lastOutbound[l.id])) lastOutbound[l.id] = tw.lastOutAt
      if (tw.lastOutAt && !isAutoText(tw.last.direction === "outbound" ? tw.last.body : "") && (!lastPersonal[l.id] || tw.lastOutAt > lastPersonal[l.id]) && tw.last.direction === "outbound") lastPersonal[l.id] = tw.lastOutAt
      lastPreview[l.id] = { speaker: tw.last.direction === "inbound" ? "customer" : isAutoText(tw.last.body) ? "auto" : "us", body: tw.last.body, at: tw.last.at }
    }
    // A form or auto quote newer than anything on the phone wins the label.
    const candidates: Array<{ at: string; speaker: "customer" | "us" | "auto" }> = []
    if (lastInbound[l.id]) candidates.push({ at: lastInbound[l.id], speaker: "customer" })
    if (lastAuto[l.id]) candidates.push({ at: lastAuto[l.id], speaker: "auto" })
    if (lastPersonal[l.id]) candidates.push({ at: lastPersonal[l.id], speaker: "us" })
    const top = candidates.sort((a, b) => b.at.localeCompare(a.at))[0]
    if (top && (!lastPreview[l.id] || top.at > lastPreview[l.id].at)) lastPreview[l.id] = { speaker: top.speaker, body: l.latest_message ?? "", at: top.at }
  }

  // A lead that never typed a name but paid a deposit has one on the order
  // (the deposit form asks). Show that name here rather than "未留名";
  // the stored row is backfilled separately, this covers the gap in between.
  const isPlaceholderName = (v: unknown) => {
    const n = typeof v === "string" ? v.trim() : ""
    return !n || /^\+?\d[\d\s().-]{6,}$/.test(n) || /^(unknown contact|unknown|guest|sms lead|caller)$/i.test(n)
  }
  const nameFromOrder: Record<string, string> = {}
  const nameless = (leads ?? []).filter((l) => isPlaceholderName(l.full_name))
  if (nameless.length > 0) {
    const phones = nameless.map((l) => (l.phone ?? "").replace(/\D/g, "").slice(-10)).filter((p) => p.length === 10)
    const { data: orders } = await supabase
      .from("orders")
      .select("customer_name, customer_phone, source_metadata")
      .not("customer_name", "is", null)
      .order("created_at", { ascending: false })
      .limit(300)
    for (const l of nameless) {
      const p = (l.phone ?? "").replace(/\D/g, "").slice(-10)
      const hit = (orders ?? []).find((o) => {
        if (isPlaceholderName(o.customer_name)) return false
        const meta = (o.source_metadata ?? {}) as Record<string, unknown>
        if (meta.lead_id === l.id) return true
        return p.length === 10 && phones.includes(p) && (o.customer_phone ?? "").replace(/\D/g, "").slice(-10) === p
      })
      if (hit?.customer_name) nameFromOrder[l.id] = String(hit.customer_name).trim()
    }
    // Persist what we just recovered (a few at a time), with an audit line, so
    // texts and templates that read leads.full_name get the name too.
    const heal = Object.entries(nameFromOrder).slice(0, 20)
    for (const [id, name] of heal) {
      const before = (leads ?? []).find((l) => l.id === id)?.full_name ?? null
      const { error: upErr } = await supabase.from("leads").update({ full_name: name, updated_at: new Date().toISOString() }).eq("id", id)
      if (!upErr) {
        await supabase.from("lead_touchpoints").insert({
          lead_id: id,
          touchpoint_type: "agent_edit",
          touchpoint_source: "admin_dashboard",
          raw_payload_json: { actor: "system:name_from_order", note: "姓名从订单补回", before: { full_name: before }, after: { full_name: name } },
        })
      }
    }
  }

  const rows = (leads ?? []).map((l) => {
    const firstResponseAt = responses[l.id] ?? null
    const responseSeconds = firstResponseAt
      ? Math.max(0, (new Date(firstResponseAt).getTime() - new Date(l.created_at).getTime()) / 1000)
      : null
    return {
      ...l,
      full_name: nameFromOrder[l.id] ?? l.full_name,
      name_source: nameFromOrder[l.id] ? "order" : "lead",
      first_response_at: firstResponseAt,
      response_seconds: responseSeconds,
      last_inbound_at: lastInbound[l.id] ?? null,
      last_outbound_at: lastOutbound[l.id] ?? null,
      last_speaker: lastPreview[l.id]?.speaker ?? null,
      last_preview: lastPreview[l.id]?.body ?? null,
      last_at: lastPreview[l.id]?.at ?? null,
      // The robot quoted and nobody followed up in person yet.
      needs_followup: !!lastAuto[l.id] && (!lastPersonal[l.id] || lastPersonal[l.id] < lastAuto[l.id]) && (!lastInbound[l.id] || lastInbound[l.id] < lastAuto[l.id]),
      event_hint: eventHint[l.id] ?? null,
    }
  })

  // One lead: the row is all the dialog needs, and stats over a window of one would only mislead.
  if (oneId) {
    return NextResponse.json({ leads: rows, viewer: publicActor(actor) })
  }

  // Stats over the returned window (newest N leads). Disqualified leads are
  // junk/test entries - they stay queryable but never count toward metrics.
  const now = Date.now()
  const dayMs = 24 * 60 * 60 * 1000
  const counted = rows.filter((r) => r.status !== "disqualified")
  const last7d = counted.filter((r) => now - new Date(r.created_at).getTime() < 7 * dayMs)
  const responded7d = last7d.filter((r) => r.response_seconds !== null)
  const within5m = responded7d.filter((r) => (r.response_seconds ?? Infinity) <= 300)
  const stats = {
    today_leads: counted.filter((r) => now - new Date(r.created_at).getTime() < dayMs).length,
    open_leads: counted.filter((r) => r.status === "new" && r.response_seconds === null).length,
    avg_response_minutes_7d: responded7d.length
      ? Math.round(responded7d.reduce((s, r) => s + (r.response_seconds ?? 0), 0) / responded7d.length / 60)
      : null,
    within_5min_rate_7d: responded7d.length
      ? Math.round((within5m.length / responded7d.length) * 100)
      : null,
    responded_count_7d: responded7d.length,
    leads_7d: last7d.length,
  }

  return NextResponse.json({ leads: rows, stats, viewer: publicActor(actor) })
}

export async function POST(request: NextRequest) {
  const actor = await resolveActor(request)
  if (!actor) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  }
  let body: { name?: string; phone?: string; email?: string; channel?: string; message?: string; adRef?: string }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 })
  }
  const name = (body.name ?? "").trim()
  const phone = (body.phone ?? "").trim()
  if (!name && !phone) {
    return NextResponse.json({ error: "name or phone required" }, { status: 400 })
  }
  const channel = MANUAL_CHANNELS.includes((body.channel ?? "") as (typeof MANUAL_CHANNELS)[number])
    ? (body.channel as string)
    : "other"

  // A Yelp conversation entered by hand files exactly like one the Yelp mail
  // filed itself (email-inbound fileYelpMessage): lead_source "yelp" so a later
  // Yelp message from the same first name lands on it, utm_source "yelp" so the
  // board counts it as Yelp (owner 2026-10-26: every channel's leads tracked here).
  const isYelp = channel === "yelp"

  const supabase = createServerSupabaseClient()
  try {
    const result = await upsertLeadFromContact(supabase, {
      name: name || phone,
      phone: phone || undefined,
      email: (body.email ?? "").trim() || undefined,
      message: (body.message ?? "").trim() || `Manual entry (${channel})`,
      leadSource: isYelp ? "yelp" : `manual_${channel}`,
      leadChannel: channel,
      ...(isYelp ? { attribution: { utm_source: "yelp" } } : {}),
      touchpointType: "manual_entry",
      touchpointSource: "admin_dashboard",
      rawPayload: { channel, actor: actor.alias },
    })
    // An [AD-xxxxxx] code from the customer's text ties this manual lead back
    // to the paid click that produced it (GA4 keeps code -> full gclid).
    const adRef = (body.adRef ?? "").trim().toUpperCase().slice(0, 16)
    if (adRef && supabase) {
      await supabase
        .from("leads")
        .update({ utm_source: "google", utm_medium: "cpc", utm_campaign: `sms_ref:${adRef}` })
        .eq("id", result.leadId)
    }
    return NextResponse.json({ ok: true, leadId: result.leadId, deduped: result.deduped })
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  const actor = await resolveActor(request)
  if (!actor) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  }

  let body: {
    leadId?: string
    leadIds?: string[]
    action?: string
    status?: string
    fields?: Record<string, unknown>
    note?: string
    /** set_hold：挂起几天，0 = 撤销。 */
    days?: number
    /** ack_replies：true = 撤销「不用回」。 */
    clear?: boolean
    /** set_heard：客人自己说的来源（原话），channel 不传就按 lib/heard-from.ts 归类。 */
    heard?: string
    channel?: string
    /** set_chef_rule：发票上几位大人按小孩算师傅工钱（"all" = 全部），null 或 clear:true 撤销。 */
    adultsAsKids?: number | "all" | null
    /** channel_message：Yelp / Facebook / Instagram 里的一条原话，in = 客人，out = 我们；at 是渠道里显示的时间。 */
    direction?: "in" | "out"
    text?: string
    at?: string
    author?: string
  }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 })
  }

  const supabase = createServerSupabaseClient()

  // Bulk archive/status — owner only.
  if (body.action === "bulk_status") {
    if (actor.role !== "owner") {
      return NextResponse.json({ error: "owner only" }, { status: 403 })
    }
    const status = typeof body.status === "string" ? body.status : ""
    const ids = Array.isArray(body.leadIds) ? body.leadIds.filter((x) => typeof x === "string") : []
    if (!ALLOWED_STATUSES.includes(status as (typeof ALLOWED_STATUSES)[number]) || ids.length === 0 || ids.length > 100) {
      return NextResponse.json({ error: "invalid bulk request" }, { status: 400 })
    }
    const { error } = await supabase
      .from("leads")
      .update({ status, updated_at: new Date().toISOString() })
      .in("id", ids)
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    for (const id of ids) {
      await logEvent(supabase, id, STATUS_CHANGE_TYPE, actor, { status, bulk: true })
    }
    return NextResponse.json({ ok: true, count: ids.length })
  }

  // Merge duplicates that automatic dedupe cannot catch: an inbound call and an
  // email inquiry from the same person share no field to match on.
  // Agents merge too: they are the ones who spot the duplicate while the
  // customer is still on the line, and parking it until the owner logs in
  // leaves a split timeline that the next person answers from blind.
  if (body.action === "merge") {
    const ids = Array.isArray(body.leadIds) ? body.leadIds.filter((x) => typeof x === "string") : []
    if (ids.length < 2 || ids.length > 10) {
      return NextResponse.json({ error: "select between 2 and 10 leads to merge" }, { status: 400 })
    }

    const { data: rows, error: fetchError } = await supabase
      .from("leads")
      .select("*")
      .in("id", ids)
      .is("merged_into", null)
    if (fetchError) {
      return NextResponse.json({ error: fetchError.message }, { status: 500 })
    }
    if (!rows || rows.length < 2) {
      return NextResponse.json({ error: "leads not found or already merged" }, { status: 400 })
    }

    // Oldest row wins: first-touch attribution and the response-time clock both
    // hang off it, so keeping a newer row would silently distort the metrics.
    const ordered = [...rows].sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    )
    const survivor = ordered[0]
    const losers = ordered.slice(1)

    // Fill only the survivor's blanks — never overwrite a value it already has.
    const FILLABLE = [
      "full_name", "phone", "normalized_phone", "email", "city_or_zip", "guest_count",
      "inquiry_reason", "source_page", "hear_about_us", "referral_code", "external_call_id",
      "manual_entry_id", "utm_source", "utm_medium", "utm_campaign", "utm_term",
      "utm_content", "gclid", "wbraid", "gbraid", "oppref",
    ] as const
    const patch: Record<string, unknown> = {}
    for (const field of FILLABLE) {
      if (survivor[field] === null || survivor[field] === undefined || survivor[field] === "") {
        const donor = losers.find((l) => l[field] !== null && l[field] !== undefined && l[field] !== "")
        if (donor) patch[field] = donor[field]
      }
    }
    patch.touchpoint_count = ordered.reduce((sum, r) => sum + (Number(r.touchpoint_count) || 1), 0)
    const latest = [...ordered].sort(
      (a, b) => new Date(b.last_seen_at ?? b.created_at).getTime() - new Date(a.last_seen_at ?? a.created_at).getTime()
    )[0]
    patch.latest_message = latest.latest_message ?? survivor.latest_message
    patch.last_seen_at = latest.last_seen_at ?? survivor.last_seen_at
    patch.updated_at = new Date().toISOString()

    const loserIds = losers.map((l) => String(l.id))

    // Touchpoints move first: if the run dies after this the timeline is still
    // whole on the survivor, and the losers are simply not yet hidden.
    const { error: moveError } = await supabase
      .from("lead_touchpoints")
      .update({ lead_id: survivor.id })
      .in("lead_id", loserIds)
    if (moveError) {
      return NextResponse.json({ error: `touchpoint move failed: ${moveError.message}` }, { status: 500 })
    }

    // external_call_id and manual_entry_id carry unique indexes, and a merged
    // row is hidden rather than deleted, so it keeps holding its value. Handing
    // the same value to the survivor while the loser still has it violates the
    // constraint. They are identity keys — after a merge the survivor is who
    // that CallSid belongs to — so they move rather than copy: clear them off
    // the losers first, in the same write that hides them.
    const surrenderedKeys = losers.map((l) => ({
      id: String(l.id),
      external_call_id: l.external_call_id ?? null,
      manual_entry_id: l.manual_entry_id ?? null,
    }))

    const { error: markError } = await supabase
      .from("leads")
      .update({
        merged_into: survivor.id,
        merged_at: new Date().toISOString(),
        external_call_id: null,
        manual_entry_id: null,
      })
      .in("id", loserIds)
    if (markError) {
      return NextResponse.json({ error: markError.message }, { status: 500 })
    }

    const { error: updateError } = await supabase.from("leads").update(patch).eq("id", survivor.id)
    if (updateError) {
      return NextResponse.json({ error: updateError.message }, { status: 500 })
    }

    await logEvent(supabase, String(survivor.id), MERGE_TYPE, actor, {
      merged_ids: loserIds,
      merged_labels: losers.map((l) => l.full_name || l.phone || l.email || String(l.id)),
      surrendered_keys: surrenderedKeys,
      filled_fields: Object.keys(patch).filter((k) => !["touchpoint_count", "updated_at", "last_seen_at", "latest_message"].includes(k)),
    })

    return NextResponse.json({ ok: true, survivorId: String(survivor.id), mergedCount: loserIds.length })
  }

  // Notes taken while the phone is ringing or connected: the drawer knows the
  // caller's number, not which lead row it belongs to, so resolve by phone the
  // same way dedupe does (last 10 digits) and fall back to creating the lead.
  if (body.action === "call_note") {
    const note = typeof body.note === "string" ? body.note.trim() : ""
    const phone = typeof body.phone === "string" ? body.phone.trim() : ""
    if (!note || !phone) {
      return NextResponse.json({ error: "note and phone required" }, { status: 400 })
    }
    const digits = phone.replace(/\D/g, "")
    const dedupeKey = digits.length > 10 ? digits.slice(-10) : digits
    if (!supabase) return NextResponse.json({ error: "database not configured" }, { status: 500 })
    if (!dedupeKey) {
      return NextResponse.json({ error: "unusable phone" }, { status: 400 })
    }
    // 员工打进来的（师傅、后勤）：不建线索、不记通话、不做小结（老板 2026-10-23，
    // Eason 打 213 问备货，App 把他建成了新线索还写了【来电小结】）。短信那边 10-13 已经这样。
    if (isStaffNumber(await loadStaffDigits(supabase), phone)) {
      return NextResponse.json({ ok: true, staff: true, skipped: true })
    }

    // The live lead on the number, not a row merged into it that was seen
    // last: a note on that one is on a hidden row (lib/merged-leads.ts).
    const match = await leadOnNumber(supabase, dedupeKey, "id", { orderBy: "last_seen_at" })

    let targetId = match?.leadId ?? ""
    if (!targetId) {
      const created = await upsertLeadFromContact(supabase, {
        name: phone,
        phone,
        message: "Call note (lead created from the softphone)",
        leadSource: "phone_inbound",
        leadChannel: "phone",
        touchpointType: "call_inbound",
        touchpointSource: "softphone",
      })
      targetId = created.leadId
    }

    const callSid = typeof body.callSid === "string" ? body.callSid : undefined
    await logEvent(supabase, targetId, NOTE_TYPE, actor, {
      note: note.slice(0, 4000),
      during_call: true,
      call_sid: callSid,
    })
    // The transcript is a wall of captions; file a two-line 【来电小结】 after the
    // response goes back to the App (owner 2026-10-20). lib/inbox.ts shows it.
    if (note.startsWith(CALL_TRANSCRIPT_PREFIX)) {
      const leadId = targetId
      after(async () => {
        const summary = await summarizeCallTranscript(note)
        if (!summary) return
        await logEvent(supabase, leadId, NOTE_TYPE, actor, { note: callSummaryNote(summary), call_summary: true, call_sid: callSid })
      })
    }
    return NextResponse.json({ ok: true, leadId: targetId })
  }

  const leadId = typeof body.leadId === "string" ? body.leadId : ""
  if (!leadId) {
    return NextResponse.json({ error: "leadId required" }, { status: 400 })
  }

  if (body.action === "mark_contacted") {
    // Idempotent: only the first agent_first_response event counts.
    const { data: existing } = await supabase
      .from("lead_touchpoints")
      .select("id")
      .eq("lead_id", leadId)
      .eq("touchpoint_type", FIRST_RESPONSE_TYPE)
      .limit(1)
    if (!existing || existing.length === 0) {
      await logEvent(supabase, leadId, FIRST_RESPONSE_TYPE, actor)
    }
    // First human touch moves a fresh lead into the pipeline.
    await supabase
      .from("leads")
      .update({ status: "qualified", updated_at: new Date().toISOString() })
      .eq("id", leadId)
      .eq("status", "new")
    return NextResponse.json({ ok: true })
  }

  // 球给客户（老板 2026-09-23 定）：他说了会回头找我们，这段时间我们不欠回复。
  // 不是一个新状态——漏斗阶段照旧，只是"等谁"这一维翻过去。days=0 撤销。
  if (body.action === "set_hold") {
    const days = Number(body.days)
    if (!Number.isFinite(days) || days < 0 || days > 60) {
      return NextResponse.json({ error: "days must be 0-60" }, { status: 400 })
    }
    const now = new Date()
    const clearing = days === 0
    const { error } = await supabase
      .from("leads")
      .update({
        hold_until: clearing ? null : new Date(now.getTime() + days * 86400_000).toISOString(),
        hold_set_at: clearing ? null : now.toISOString(),
        updated_at: now.toISOString(),
      })
      .eq("id", leadId)
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    await logEvent(supabase, leadId, NOTE_TYPE, actor, {
      note: clearing ? "撤销「等客户回」" : `等客户回 · ${days} 天（客人说他会回头联系我们）`,
    })
    return NextResponse.json({ ok: true })
  }

  // 「这条不用回」——老板 2026-09-24 定（Natalie 的一句道谢每隔几分钟响一次）。
  // 水位线：这一刻之前的消息都算处理完了，客人再发新的照样响。撤销传 clear:true。
  if (body.action === "ack_replies") {
    const clearing = body.clear === true
    const now = new Date()
    const { error } = await supabase
      .from("leads")
      .update({ acked_until: clearing ? null : now.toISOString(), updated_at: now.toISOString() })
      .eq("id", leadId)
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    await logEvent(supabase, leadId, NOTE_TYPE, actor, {
      note: clearing ? "撤销「不用回」" : "标记「不用回」：到此为止的消息都不需要回复（新消息会重新提醒）",
    })
    return NextResponse.json({ ok: true, ackedUntil: clearing ? null : now.toISOString() })
  }

  if (body.action === "set_status") {
    const status = typeof body.status === "string" ? body.status : ""
    if (!ALLOWED_STATUSES.includes(status as (typeof ALLOWED_STATUSES)[number])) {
      return NextResponse.json({ error: "invalid status" }, { status: 400 })
    }
    // 标成流失 / 无效 = 「这条我处理完了」。以前还要再点一次「不用回」手机才安静，
    // 老板 2026-09-27 标了流失、手机照响（760-442-9280）。把水位线一起推到现在：
    // 已经看过的消息不再提醒，客人回头再发新的照样响。
    const closing = status === "lost" || status === "disqualified"
    const nowIso = new Date().toISOString()
    const { error } = await supabase
      .from("leads")
      .update({ status, updated_at: nowIso, ...(closing ? { acked_until: nowIso } : {}) })
      .eq("id", leadId)
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    await logEvent(supabase, leadId, STATUS_CHANGE_TYPE, actor, { status })
    return NextResponse.json({ ok: true })
  }

  // 推销电话拦在 213 订餐线外（老板 2026-10-28：「不允许他们打这个 booking line，影响正常客人」）。
  // 以后这个号码打来直接 <Reject>，见 lib/blocked-callers.ts。clear:true 撤销。
  // 订过派对的号码不拦：拦错一个客人比多接一通推销贵。
  if (body.action === "block_caller") {
    if (!supabase) return NextResponse.json({ error: "database not configured" }, { status: 500 })
    const { data: row } = await supabase.from("leads").select("phone, normalized_phone").eq("id", leadId).maybeSingle()
    const lead = row as { phone: string | null; normalized_phone: string | null } | null
    if (!lead) return NextResponse.json({ error: "lead not found" }, { status: 404 })
    const digits = phoneDigits10(lead.phone ?? lead.normalized_phone)
    if (!digits) return NextResponse.json({ error: "lead has no phone" }, { status: 400 })
    if (body.clear === true) {
      const { error } = await supabase.from("blocked_callers").delete().eq("phone_digits", digits)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      await logEvent(supabase, leadId, NOTE_TYPE, actor, { note: "[block] 撤销拦截：这个号码打 213 照常响铃" })
      return NextResponse.json({ ok: true, digits, blocked: false })
    }
    const { data: won } = await supabase.from("leads").select("id").eq("normalized_phone", digits).eq("status", "won").limit(1)
    if (won && won.length > 0) {
      return NextResponse.json({ error: "this number has booked a party; not blocking it" }, { status: 409 })
    }
    const why = String(body.note ?? "").trim().slice(0, 300)
    const nowIso = new Date().toISOString()
    const { error } = await supabase
      .from("blocked_callers")
      .upsert({ phone_digits: digits, lead_id: leadId, reason: why || null, blocked_by: actor.alias, blocked_at: nowIso }, { onConflict: "phone_digits" })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    await supabase.from("leads").update({ status: "disqualified", updated_at: nowIso, acked_until: nowIso }).eq("id", leadId)
    await logEvent(supabase, leadId, STATUS_CHANGE_TYPE, actor, { status: "disqualified" })
    await logEvent(supabase, leadId, NOTE_TYPE, actor, {
      note: `[block] 推销电话，213 线已拦截：以后打来直接挂断（对方听到空号提示），不响铃、不建线索、不发短信${why ? `。${why}` : ""}`,
    })
    return NextResponse.json({ ok: true, digits, blocked: true })
  }

  // Field corrections (typos in name/phone/etc). Full before/after audit trail.
  if (body.action === "update_fields") {
    const fields = body.fields ?? {}
    const updates: Record<string, unknown> = {}
    for (const key of EDITABLE_FIELDS) {
      if (key in fields) {
        updates[key] = key === "guest_count" ? Number(fields[key]) || null : String(fields[key] ?? "").trim() || null
      }
    }
    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ error: "no editable fields" }, { status: 400 })
    }
    // The inbox and the inbound-text dedupe find a lead by normalized_phone, not phone. A number typed in here
    // (a Yelp lead's, a correction) without it left the lead unmatched: Heidi's first text back on 2026-11-20
    // opened a second lead for her booked Yelp one.
    if ("phone" in updates) updates.normalized_phone = phoneDigits10(updates.phone as string | null) || null
    const { data: before } = await supabase
      .from("leads")
      .select(EDITABLE_FIELDS.join(", "))
      .eq("id", leadId)
      .single()
    const { error } = await supabase
      .from("leads")
      .update({ ...updates, updated_at: new Date().toISOString() })
      .eq("id", leadId)
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    await logEvent(supabase, leadId, EDIT_TYPE, actor, { before, after: updates })
    return NextResponse.json({ ok: true })
  }

  // 客人自己说的来源（老板 2026-10-10）：只记在 heard_*，不改系统渠道——
  // 客人说的 "Google" 分不出是广告还是自然搜索。
  if (body.action === "set_heard") {
    const heard = String(body.heard ?? "").trim().slice(0, 300)
    if (!heard) {
      return NextResponse.json({ error: "heard required" }, { status: 400 })
    }
    if (body.channel !== undefined && !isHeardChannel(body.channel)) {
      return NextResponse.json({ error: `channel must be one of ${HEARD_CHANNELS.join(", ")}` }, { status: 400 })
    }
    const channel = isHeardChannel(body.channel) ? body.channel : classifyHeard(heard)
    const now = new Date().toISOString()
    const { data: row } = await supabase.from("leads").select("heard_asked_at").eq("id", leadId).maybeSingle()
    const { error } = await supabase
      .from("leads")
      .update({
        heard_from: heard,
        heard_channel: channel,
        heard_at: now,
        heard_asked_at: (row as { heard_asked_at?: string | null } | null)?.heard_asked_at ?? now,
        updated_at: now,
      })
      .eq("id", leadId)
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    await logEvent(supabase, leadId, NOTE_TYPE, actor, { note: `[heard] ${heard} → ${channel}（${HEARD_LABELS[channel]}）` })
    return NextResponse.json({ ok: true, channel, label: HEARD_LABELS[channel] })
  }

  // 师傅工钱的特殊人头规则（老板 2026-10-10，April 35 个 12–13 岁男孩）：谈价时
  // 定在线索上，算工钱时顺着订单的 lead_id 自动用（app/api/admin/chefs），
  // 派师傅、结账的人不用记得手改。发票照常按大人记（备料按成人份量）。
  if (body.action === "set_chef_rule") {
    const clearing = body.adultsAsKids === null || body.clear === true
    const rule = clearing ? null : normalizeChefPayRule({ adultsAsKids: body.adultsAsKids, note: body.note })
    if (!clearing && !rule) {
      return NextResponse.json({ error: 'adultsAsKids must be a positive number or "all"' }, { status: 400 })
    }
    const now = new Date().toISOString()
    const stored = rule ? { ...rule, setAt: now, setBy: actor.name ?? actor.alias } : null
    const { error } = await supabase.from("leads").update({ chef_pay_rule: stored, updated_at: now }).eq("id", leadId)
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    await logEvent(supabase, leadId, NOTE_TYPE, actor, {
      note: rule ? `[data] 师傅工钱特殊规则：${describeChefPayRule(rule)}${rule.note ? `（${rule.note}）` : ""}` : "[data] 撤销师傅工钱特殊规则",
    })
    return NextResponse.json({ ok: true, rule: stored })
  }

  if (body.action === "add_note") {
    const note = (body.note ?? "").trim()
    if (!note) {
      return NextResponse.json({ error: "note required" }, { status: 400 })
    }
    // A wrong id (an order id pasted where the lead id goes) came back ok while
    // the insert failed on the foreign key, so the note just vanished (twice,
    // last on 2026-10-13). Say so instead.
    const error = await logEvent(supabase, leadId, NOTE_TYPE, actor, { note: note.slice(0, 2000) })
    if (error) {
      const missing = error.code === "23503"
      return NextResponse.json({ error: missing ? "lead not found" : error.message }, { status: missing ? 404 : 500 })
    }
    return NextResponse.json({ ok: true })
  }

  // 渠道里的原话抄进工作台（老板 2026-10-26）：Yelp / Facebook / Instagram 的对话
  // 没有接口能读，巡查回一条就抄一条，客人的、我们的都抄，时间用渠道里显示的。
  // 同一条抄两次只落一次（lib/channel-messages.ts）。
  if (body.action === "channel_message") {
    if (!supabase) return NextResponse.json({ error: "database not configured" }, { status: 500 })
    const channel = body.channel
    const direction = body.direction
    const text = (body.text ?? "").trim()
    if (!isMessageChannel(channel)) {
      return NextResponse.json({ error: `channel must be one of ${Object.keys(CHANNEL_LABELS).join(", ")}` }, { status: 400 })
    }
    if (direction !== "in" && direction !== "out") {
      return NextResponse.json({ error: "direction must be in or out" }, { status: 400 })
    }
    if (!text) {
      return NextResponse.json({ error: "text required" }, { status: 400 })
    }
    const atMs = body.at ? Date.parse(body.at) : Date.now()
    if (!Number.isFinite(atMs) || atMs > Date.now() + 5 * 60_000) {
      return NextResponse.json({ error: "at must be a time that has passed" }, { status: 400 })
    }
    const at = new Date(atMs).toISOString()
    const { error } = await supabase.from("lead_touchpoints").insert({
      lead_id: leadId,
      touchpoint_type: direction === "in" ? CHANNEL_IN : CHANNEL_OUT,
      touchpoint_source: channel,
      external_touchpoint_id: channelMessageKey(leadId, direction, at, text),
      occurred_at: at,
      raw_payload_json: { channel, body: text.slice(0, 4000), author: (body.author ?? "").trim().slice(0, 80) || null, actor: actor.alias },
    })
    if (error?.code === "23505") return NextResponse.json({ ok: true, duplicate: true })
    if (error) {
      const missing = error.code === "23503"
      return NextResponse.json({ error: missing ? "lead not found" : error.message }, { status: missing ? 404 : 500 })
    }
    if (direction === "in") {
      // The list's preview and "最近一条" read latest_message, like a Yelp mail.
      await supabase
        .from("leads")
        .update({ latest_message: `[${CHANNEL_LABELS[channel]}] ${text}`.slice(0, 500), updated_at: new Date().toISOString() })
        .eq("id", leadId)
    } else {
      // Our first reply in the channel is the lead's first response, at the time it went out.
      const { data: first } = await supabase.from("lead_touchpoints").select("id").eq("lead_id", leadId).eq("touchpoint_type", FIRST_RESPONSE_TYPE).limit(1)
      if (!first || first.length === 0) {
        await supabase.from("lead_touchpoints").insert({
          lead_id: leadId,
          touchpoint_type: FIRST_RESPONSE_TYPE,
          touchpoint_source: "admin_dashboard",
          occurred_at: at,
          raw_payload_json: { actor: actor.alias, via: channel },
        })
        await supabase.from("leads").update({ status: "qualified", updated_at: new Date().toISOString() }).eq("id", leadId).eq("status", "new")
      }
    }
    return NextResponse.json({ ok: true })
  }

  return NextResponse.json({ error: "unknown action" }, { status: 400 })
}
