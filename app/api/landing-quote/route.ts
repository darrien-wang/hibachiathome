import { createShortLink } from "@/lib/short-link"
import { CRON_PURPOSE_META_LEADS, isCronCall } from "@/lib/cron-key"
import { type NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { isPlaceholderName, readAttributionFromCookieHeader, upsertLeadFromContact } from "@/lib/leads"
import { fetchSmsThread, sendSms, toE164 } from "@/lib/sms-thread"
import { blockReason, lookupLineType, smsCapable } from "@/lib/phone-line-type"
import { customerInConversation } from "@/lib/customer-forms"
import { sendCustomerEmail, sendSupportNotificationEmail } from "@/lib/ops-notifications"
import { rateLimit, tooManyRequests } from "@/lib/rate-limit"
import { escapeHtml } from "@/lib/escape-html"
import { getCityTravel } from "@/config/city-travel"
import { placeName } from "@/lib/first-response"
import { cityForZip } from "@/lib/zip-city"
import { minimumNote, partyLine } from "@/lib/landing-quote-text"
import { isDateClosed } from "@/lib/closed-dates"
import { LOCK_CHANGE_TERMS, lockLinkLine } from "@/lib/lock-deposit"
import { FULL_SETUP_PER_GUEST, TABLES_CHAIRS_PER_GUEST, TRAVEL_FREE_RADIUS_MILES, calcSimpleEstimate, checkWeekdayEligibility } from "@/config/pricing-rules"

// Rentals, said up front (2026-09-27 audit): tables/chairs/plates was the
// most-asked question in 15 days of texts, and competitors bundle them, so a
// quote that stays silent reads as "included" until the day of the party.
const RENTALS_LINE = `Tables, chairs & linens $${TABLES_CHAIRS_PER_GUEST}/guest, plates & silverware $${FULL_SETUP_PER_GUEST - TABLES_CHAIRS_PER_GUEST} - or use your own.`

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// "Text me this quote" on the ad landing pages (决策日志 D-0911-05).
//
// The estimator card used to send visitors to /quote to re-enter everything;
// 8% of paid sessions survived that hop. Now the card itself is the form: one
// phone number, and this route (1) records the lead with its click ids,
// (2) texts the visitor their estimate plus a deposit link from the business
// line, (3) mirrors it by email when they gave one, (4) wakes ops. The price
// is recomputed here from config so the text never disagrees with the site.

const BASE_URL = "https://www.realhibachi.com"
const LIMIT = 6
const WINDOW_SECONDS = 600

type Body = {
  citySlug?: string
  cityName?: string
  source?: string
  adults?: number
  kids?: number
  eventDate?: string
  plan?: "weekday" | "standard"
  travelFee?: number
  /** Sent by estimators on pages that cover many distances: the fee is not
   * known yet, so the text must not promise "no travel fee". */
  travelPending?: boolean
  phone?: string
  email?: string
  name?: string
  /** Which surface asked: the city landing card (default), the /quote unlock
   * step, or an AI agent via /api/agent/quote-request (D-0917-06). */
  channel?: "website_landing_quote" | "website_quote_unlock" | "ai_agent"
  /** Free text from /api/agent/quote-request: agent name, under-5s, ZIP, customer notes. */
  notes?: string
  /**
   * Landing card, 2026-09-13 (D-0913-08): "contact" is step 1 — save the lead
   * as soon as mobile + email are given, send nothing yet. "quote" (default)
   * is step 2 — text + email the exact price and wake ops.
   */
  stage?: "contact" | "quote"
  /** "leave": fired by a beacon when a step-2 visitor leaves without tapping
   * "Text me this quote". Same send, but skipped if a quote already went out. */
  auto?: "leave"
  pagePath?: string
  /** The card asked a Meta ad visitor for a headcount and a date (D-1019-02). */
  metaQualified?: boolean
  /** That visitor tapped "No date yet": text the price, but file a price check, not a lead. */
  noDateYet?: boolean
}

const asStr = (v: unknown, max = 120) => (typeof v === "string" ? v.trim().slice(0, max) : "")
const asInt = (v: unknown, min: number, max: number) => {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min
}
const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

function describeDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!m) return ""
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  // Year included: people do book a year out, and "Sat, Oct 9" without it reads
  // as this year in the workbench (it was a 2027 party).
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" })
}

// What a card on a page without a town sends (the gallery, the home page,
// /quote, the LA hub) - a region, not a place to price travel to.
const REGION_LABEL = /^(southern california|la & orange county)$/i

/**
 * The town from this phone's last quote in the past day, for a card that only
 * knows the region. 951-742 (2026-10-16) got Big Bear Lake at $871.50 with ~$33
 * travel, tapped the /gallery card three minutes later and was re-texted
 * "updated for 15 adults in Southern California: $838.50 ... Travel to Southern
 * California is confirmed from your address" - the travel gone and the lead's
 * city overwritten with the region.
 */
async function lastTownQuote(
  supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>,
  phoneE164: string,
): Promise<{ city: string; travelFee: number; travelPending: boolean } | null> {
  const { data: leads } = await supabase.from("leads").select("id").eq("normalized_phone", phoneE164.replace(/\D/g, "").slice(-10)).limit(10)
  const ids = ((leads ?? []) as Array<{ id: string }>).map((l) => l.id)
  if (!ids.length) return null
  const { data: rows } = await supabase
    .from("lead_touchpoints")
    .select("raw_payload_json, created_at")
    .in("lead_id", ids)
    .eq("touchpoint_type", "landing_quote_text")
    .gte("created_at", new Date(Date.now() - 24 * 3600_000).toISOString())
    .order("created_at", { ascending: false })
    .limit(10)
  for (const r of (rows ?? []) as Array<{ raw_payload_json: Record<string, unknown> | null }>) {
    const p = r.raw_payload_json ?? {}
    const city = asStr(p.cityName, 60)
    if (!city || REGION_LABEL.test(city)) continue
    const c = (p.computed ?? {}) as Record<string, unknown>
    return { city, travelFee: Math.max(0, Math.round(Number(c.travelFee) || 0)), travelPending: Boolean(p.travelPending) }
  }
  return null
}

export async function POST(request: NextRequest) {
  // The Meta lead-form cron (/api/admin/meta-leads) hands leads to this route
  // from one server address; the per-IP limit is for browsers, not for it.
  const limited = isCronCall(request, CRON_PURPOSE_META_LEADS) ? { ok: true } : await rateLimit("landing-quote", request, LIMIT, WINDOW_SECONDS)
  if (!limited.ok) {
    // tooManyRequests() is a plain {status, body}; returning it directly made
    // the handler throw (a 500, not a 429).
    const { status, body } = tooManyRequests()
    return NextResponse.json(body, { status })
  }

  let body: Body
  try {
    body = (await request.json()) as Body
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 })
  }

  const phoneE164 = toE164(asStr(body.phone, 32))
  if (!phoneE164) return NextResponse.json({ ok: false, error: "phone_invalid" }, { status: 400 })
  // Email is required since 2026-09-13: the exact price goes out on both
  // channels, and T-Mobile is currently rejecting our texts.
  const email = asStr(body.email, 120).toLowerCase()
  if (!email) return NextResponse.json({ ok: false, error: "email_required" }, { status: 400 })
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ ok: false, error: "email_invalid" }, { status: 400 })
  const name = asStr(body.name, 80)
  const leadChannel =
    body.channel === "website_quote_unlock" || body.channel === "ai_agent" ? body.channel : "website_landing_quote"
  const notes = asStr(body.notes, 800)
  const surfaceLabel = leadChannel === "website_quote_unlock" ? "Quote unlock" : leadChannel === "ai_agent" ? "AI agent quote" : "Landing quote"
  const contactOnly = body.stage === "contact"

  const typedCity = asStr(body.cityName, 60) || "Southern California"
  const supabase = createServerSupabaseClient()
  // A region card after a town quote keeps the town and its travel.
  const carried =
    !contactOnly && supabase && REGION_LABEL.test(typedCity) ? await lastTownQuote(supabase, phoneE164).catch(() => null) : null
  const cityName = carried?.city ?? typedCity
  // What the customer reads: the card's cityName is whatever they typed ("idyllwild").
  // A ZIP becomes its town ("92201" -> "Indio"); region labels stay as typed.
  const cityLabel = placeName(cityName) || cityForZip(cityName) || cityName
  const citySlug = asStr(body.citySlug, 60).replace(/[^a-z0-9-]/gi, "") || "socal"
  const source = asStr(body.source, 60) || `landing_${citySlug.replace(/-/g, "_")}`
  const adults = asInt(body.adults, 1, 200)
  const kids = asInt(body.kids, 0, 100)
  // A date already gone is treated as "date TBD": quoting "Mon, Aug 3, 2026" on
  // Oct 2 got an instant STOP (626-206-1118, 2026-10-02). ISO strings compare
  // correctly as text; "today" is Pacific, where every party is.
  const todayPacific = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date())
  const rawEventDate = /^\d{4}-\d{2}-\d{2}$/.test(asStr(body.eventDate, 10)) ? asStr(body.eventDate, 10) : ""
  const eventDate = rawEventDate && rawEventDate >= todayPacific ? rawEventDate : ""
  const travelFee = carried ? carried.travelFee : Math.max(0, Math.round(Number(body.travelFee) || 0))
  // "No travel fee" is a promise. A client can send $0 for a place it never
  // measured, so a city the travel table prices above $0 is never called
  // free here - the text says the fee is confirmed from the address instead.
  const tableTravel = getCityTravel(cityName.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""))
  const travelPending =
    (carried ? carried.travelPending : Boolean(body.travelPending)) || (travelFee === 0 && Boolean(tableTravel && tableTravel.fee > 0))

  // Price from config, never from the client. With a date the weekday rate is
  // decided by the real rule (Mon–Thu, blackouts); without one the visitor's
  // pick stands and the text says it is a Mon–Thu price.
  const eligibility = eventDate ? checkWeekdayEligibility(eventDate, { adult: adults, child: kids, toddler: 0 }) : null
  const weekday = eligibility ? eligibility.isEligible : body.plan === "weekday"
  // Same shared calculation as the on-page estimator: the day's rate, then
  // the $599 floor on every date (the old weekday branch skipped the floor and
  // under-quoted small Mon–Thu parties). No party-size discount since
  // 2026-11-05 (D-1105-01).
  const est = calcSimpleEstimate({ adults, kids, weekdaySpecial: weekday, travelFee })
  const subtotal = est.subtotal
  const total = est.total
  const planLabel = weekday ? "Weekday Special (Mon–Thu)" : "Standard (any day)"
  // When the minimum set the price the text says so: "$599.00 for 1 adults"
  // read as $599 a head (Susan Romero, 2026-10-22).
  const minimum = minimumNote(est, adults + kids)

  const attribution = readAttributionFromCookieHeader(request.headers.get("cookie"))
  const pagePath = asStr(body.pagePath, 200) || `/hibachi-at-home/${citySlug}`
  const guestsLine = partyLine(adults, kids)
  const dateLine = eventDate ? describeDate(eventDate) : "date TBD"

  // A customer we are already talking to (texted us in the last two weeks, or
  // booked) gets no automatic quote when they fill the form again (owner
  // 2026-10-08). The form is filed as the customer talking (landing_contact,
  // stage "quote"), so the inbox puts it in front of a person, who answers with
  // the right numbers; the card's untouched default of 15 never goes out as a
  // price. A leave-beacon from such a customer is dropped: they asked for nothing.
  let talking = false
  if (!contactOnly && supabase) {
    const [thread, { data: known }] = await Promise.all([
      fetchSmsThread(phoneE164, 40).catch(() => []),
      supabase.from("leads").select("status").eq("normalized_phone", phoneE164.replace(/\D/g, "").slice(-10)).limit(10),
    ])
    talking = customerInConversation(thread, ((known ?? []) as Array<{ status: string | null }>).map((l) => l.status), Date.now())
    if (talking && body.auto === "leave") return NextResponse.json({ ok: true, stage: "quote", skipped: "in_conversation" })
  }
  // A Meta ad visitor who asked for the price with no party date (D-1019-02).
  // They get the same text and email - they gave a number to get a price - but
  // the row is a price check, not a lead: parked 45 days, out of the first-
  // response robot (status leaves "new"), the inbox queue (hold) and the lead
  // counts (lead_attribution.counts_as_lead). A date or a text from them lifts
  // it. Sep-Oct: 72 such leads, 0 bookings, 72 follow-ups.
  const priceCheck = !contactOnly && !talking && body.noDateYet === true && !eventDate
  let leadId: string | null = null
  if (supabase) {
    try {
      const lead = await upsertLeadFromContact(supabase, {
        name,
        phone: phoneE164,
        email,
        reason: "Booking Request",
        message: talking
          ? `Re-quoted on the site (${cityName}) while we are talking: card says ${guestsLine} · ${planLabel} · ${dateLine} · ${money(total)} - no automatic text, answer by hand`
          : contactOnly
          ? `Landing contact (${cityName}): gave mobile + email, quote step pending · card default ${guestsLine} · ${planLabel}`
          : priceCheck
          ? `Price check (${cityName}, Meta, no date yet): ${guestsLine} · ${planLabel} · est. ${money(total)} - price texted, parked 45 days, not a lead until a date or a reply`
          : `${surfaceLabel} (${cityName}): ${guestsLine} · ${planLabel} · ${dateLine} · est. ${money(total)}${travelFee ? ` incl. ~$${travelFee} travel` : ""}${notes ? ` · ${notes}` : ""}`,
        leadSource: source,
        leadChannel,
        leadType: "booking_inquiry",
        cityOrZip: cityName,
        // The contact step has no real party yet (the card's default), so
        // store no guest count; the quote step writes the real one. A customer
        // we are talking to keeps the count the conversation settled.
        guestCount: contactOnly || talking ? undefined : adults + kids,
        adultCount: contactOnly || talking ? undefined : adults,
        childCount: contactOnly || talking ? undefined : kids,
        touchpointType: contactOnly || talking ? "landing_contact" : priceCheck ? "landing_price_check" : "landing_quote_text",
        touchpointSource: source,
        sourcePage: pagePath,
        attribution,
        // A carried town is stored as the quote's city, so the next comparison
        // (and the next region card) sees the town that was actually priced.
        rawPayload: {
          ...body,
          ...(carried ? { cityName, travelPending, cardCity: typedCity } : {}),
          phone: phoneE164,
          computed: {
            weekday, subtotal, total, travelFee,
            // Keep the effective travel state alongside the formal estimate, including
            // when the city table overrides the incoming flag. Preserve the raw input.
            ...(!contactOnly && !talking && !priceCheck ? { travelPending: travelPending && travelFee === 0 } : {}),
          },
        },
      })
      leadId = lead.leadId
      // A leave-beacon must not repeat a quote the visitor already tapped for
      // (or an earlier beacon sent). The upsert above just wrote this call's
      // own landing_quote_text touchpoint, so a second one in the last day
      // means the price has already gone out.
      if (!contactOnly && body.auto === "leave") {
        const { count } = await supabase
          .from("lead_touchpoints")
          .select("id", { count: "exact", head: true })
          .eq("lead_id", lead.leadId)
          .in("touchpoint_type", ["landing_quote_text", "landing_price_check"])
          .gte("created_at", new Date(Date.now() - 24 * 3600_000).toISOString())
        if ((count ?? 0) > 1) return NextResponse.json({ ok: true, stage: "quote", leadId, skipped: "already_sent" })
      }
    } catch (error) {
      console.error("[LEAD_PERSISTENCE_FAILED] landing-quote", { error: error instanceof Error ? error.message : String(error), phoneE164, source })
    }
  }

  // The quote step carries the real party. The contact step saved the card's
  // default (15 adults), and the shared upsert only fills empty fields, so the
  // workbench kept showing 15 guests for an 8-person quote (2026-09-13).
  if (!contactOnly && !talking && supabase && leadId) {
    const now = new Date()
    const party = { guest_count: adults + kids, adult_count: adults, child_count: kids, city_or_zip: cityName, updated_at: now.toISOString() }
    if (priceCheck) {
      const { error: partyError } = await supabase
        .from("leads")
        .update({ ...party, price_check_at: now.toISOString(), hold_until: new Date(now.getTime() + 45 * 86400_000).toISOString(), hold_set_at: now.toISOString() })
        .eq("id", leadId)
      if (partyError) console.error("[landing-quote] price-check park failed", { leadId, error: partyError.message })
      // Out of lead-watch's first-response pass, which only looks at "new".
      await supabase.from("leads").update({ status: "qualified" }).eq("id", leadId).eq("status", "new")
      await supabase.from("lead_touchpoints").insert([
        {
          lead_id: leadId,
          touchpoint_type: "agent_note",
          touchpoint_source: "landing_quote",
          raw_payload_json: {
            note: `[price check] Meta visitor with no party date: price texted (${money(total)} for ${guestsLine}), parked 45 days, not counted as a lead until they give a date or write back (D-1019-02).`,
          },
        },
      ])
    } else {
      const { error: partyError } = await supabase.from("leads").update(party).eq("id", leadId)
      if (partyError) console.error("[landing-quote] party refresh failed", { leadId, error: partyError.message })
      // A price check that came back with a date is a lead from now on.
      await supabase.from("leads").update({ price_check_at: null, hold_until: null, hold_set_at: null }).eq("id", leadId).not("price_check_at", "is", null)
    }
  }

  // A second quote for the same lead within half an hour is almost always the
  // same party with a changed headcount or city. Esme (2026-09-27) got two
  // full quotes five minutes apart, each with its own party-size code (there
  // is none since 2026-11-05), and called to ask why the price kept changing.
  // The second text now says what changed and why, instead of starting over.
  let previous: { guests: number; city: string; total: number; travelFee: number } | null = null
  if (!contactOnly && supabase && leadId) {
    const { data: prior } = await supabase
      .from("lead_touchpoints")
      .select("raw_payload_json, created_at")
      .eq("lead_id", leadId)
      .eq("touchpoint_type", "landing_quote_text")
      .gte("created_at", new Date(Date.now() - 30 * 60_000).toISOString())
      .order("created_at", { ascending: false })
      .limit(2)
    // [0] is the touchpoint this call just wrote; [1] is the quote before it.
    const p = ((prior ?? [])[1]?.raw_payload_json ?? null) as Record<string, unknown> | null
    const c = (p?.computed ?? null) as Record<string, unknown> | null
    if (p && c && typeof c.total === "number") {
      previous = {
        guests: (Number(p.adults) || 0) + (Number(p.kids) || 0),
        city: String(p.cityName ?? ""),
        total: c.total,
        travelFee: Number(c.travelFee) || 0,
      }
    }
  }
  const updated =
    previous !== null &&
    (previous.guests !== adults + kids || previous.city !== cityName || Math.round(previous.total) !== Math.round(total))
  const whyLines: string[] = []
  if (updated && previous) {
    if (previous.travelFee !== travelFee) {
      whyLines.push(
        // Same rule as travelLine below (owner 2026-11-21): counted from West Covina, confirmed from the address.
        travelFee
          ? `This one includes ~$${travelFee} travel from our West Covina location, confirmed from your address.`
          : travelPending
            ? `Travel to ${cityLabel} is confirmed from your address.`
            : `Travel is free within ${TRAVEL_FREE_RADIUS_MILES} miles of our West Covina location, confirmed from your address.`,
      )
    }
  }

  // Step 1 stops here: the lead exists, nothing has been sent. If the visitor
  // never reaches step 2 the daily unanswered-leads report still lists them.
  if (contactOnly) return NextResponse.json({ ok: true, stage: "contact", leadId })

  // A customer we are talking to: nothing automatic goes out. Ops hears about
  // it, and the inbox lists the form as the customer's turn.
  if (talking) {
    const workbench = leadId ? `${BASE_URL}/admin/leads?lead=${leadId}` : `${BASE_URL}/admin/leads`
    await sendSupportNotificationEmail({
      subject: `🔁 Re-quote from a customer we're talking to · ${cityName} · ${guestsLine} · ${phoneE164}`,
      text: [
        `${phoneE164}${name ? ` · ${name}` : ""} filled the price card again while we are in a conversation (texted us in the last 14 days, or booked).`,
        `Card says: ${guestsLine} · ${planLabel} · ${dateLine} · ${money(total)} - an untouched card says 15 adults.`,
        "No automatic text or email went out. Answer by hand with the numbers from the conversation.",
        `Workbench: ${workbench}`,
      ].join("\n"),
      html: `<p><strong>${escapeHtml(phoneE164)}</strong>${name ? ` · ${escapeHtml(name)}` : ""} filled the price card again while we are in a conversation.</p>
<p>Card says: ${escapeHtml(guestsLine)} · ${escapeHtml(planLabel)} · ${escapeHtml(dateLine)} · ${money(total)} (an untouched card says 15 adults).</p>
<p>No automatic text or email went out. <a href="${workbench}">Answer by hand</a> with the numbers from the conversation.</p>`,
    })
    return NextResponse.json({ ok: true, leadId, personal: true, smsDelivered: false, emailed: false, total, weekday, depositUrl: null })
  }

  // Deposit link: the same prefilled /deposit/pay the quote page uses, with
  // the lead id so the paid order links back to this text.
  const dp = new URLSearchParams({
    source: "quote",
    location: cityName,
    adults: String(adults),
    kids: String(kids),
    estimate_low: String(Math.round(total)),
    estimate_high: String(Math.round(total)),
  })
  if (eventDate) dp.set("event_date", eventDate)
  if (travelPending && travelFee === 0) dp.set("travel_pending", "1")
  if (email) dp.set("customer_email", email)
  // Without this the deposit page falls back to "Guest", which then rides
  // into the Stripe metadata, the placeholder booking and the success page.
  if (name && !isPlaceholderName(name)) dp.set("customer_name", name)
  if (leadId) dp.set("lead_id", leadId)
  // Click ids ride along so a deposit paid from the text still attributes;
  // the utm_* set already lives on the lead.
  for (const k of ["gclid", "wbraid", "gbraid", "oppref"] as const) if (attribution[k]) dp.set(k, attribution[k] as string)
  const longDepositUrl = `${BASE_URL}/deposit/pay?${dp.toString()}`
  // Text a short link: the prefilled URL alone is ~300 characters. Falls back
  // to the long one if the shortener is unavailable - the quote must still go.
  const depositUrl = (await createShortLink(longDepositUrl, { leadId, createdBy: "landing-quote" }))?.shortUrl ?? longDepositUrl

  // Travel goes by the party's address, counted from our West Covina location (owner 2026-11-21: 「以后口径都确认一下
  // 以实际的地址为准，然后和他们说我们的location 在 west covina」). A city page prices the page's city until we have an
  // address, so no line may read as final: Christy's "No travel fee for your area" from the Riverside page was for a
  // party in Rancho Mirage ($54.10 of travel), and the order follows the address.
  const travelLine = travelFee
    ? `Includes ~$${travelFee} travel from our West Covina location (first ${TRAVEL_FREE_RADIUS_MILES} mi free), confirmed from your address.`
    : travelPending
      ? `Travel: first ${TRAVEL_FREE_RADIUS_MILES} mi from our West Covina location are free, then $1/mile, confirmed from your address.`
      : `Travel is free within ${TRAVEL_FREE_RADIUS_MILES} miles of our West Covina location, confirmed from your address.`
  // A day the owner closed (lib/closed-dates.ts): the price goes out, the lock
  // link does not - the page would refuse the day anyway. A person takes the
  // lead from here (the lead watch hands it over instead of texting "open").
  const dayClosed = await isDateClosed(supabase, eventDate || null)
  const smsBody = (
    updated
      ? [
          `Real Hibachi: updated for ${guestsLine} in ${cityLabel}: ${money(total)} (${planLabel}${eventDate ? `, ${dateLine}` : ""})${minimum ? ` - ${minimum}` : ""}.`,
          ...whyLines,
          // The travel line is only repeated when it did not just get explained.
          previous && previous.travelFee !== travelFee ? null : travelLine,
          dayClosed ? null : `Same deposit link locks your date: ${depositUrl}`,
          "Please reply here with any questions, we answer fast. Reply STOP to opt out.",
        ]
      : [
          // The listed price. Nothing about tax or payment method is brought up
          // before the booking is confirmed (owner 2026-10-06): the invoice and
          // the pay page carry the itemised bills.
          // The minimum note comes after the party: the caller card reads the
          // first "N adults" in our texts as the party size.
          `Real Hibachi: your ${cityLabel} hibachi price is ${money(total)} for ${guestsLine} (${planLabel}${eventDate ? `, ${dateLine}` : ""})${minimum ? ` - ${minimum}` : ""}.`,
          travelLine,
          // The lock charges a $9.90 deposit that comes off the total (owner 2026-12-01).
          dayClosed ? null : lockLinkLine(depositUrl),
          // The single most-asked question in the 09-13..09-27 audit (10+ threads),
          // and the one that cost a corporate customer his plates on the day: say it
          // before they have to ask. Numbers come from config/pricing-rules.
          RENTALS_LINE,
          "Please reply here with any questions, we answer fast. Reply STOP to opt out.",
        ]
  )
    .filter((line): line is string => Boolean(line))
    .join(" ")
  // Landline / fixed VoIP: the text would bounce minutes later (30006), so it
  // is not sent at all - the quote goes by email below and the lead carries
  // the same sms_blocked flag the carrier bounce would have set, which is what
  // lead-watch, the desk brake and the inbox reminder already read.
  const line = await lookupLineType(phoneE164, { supabase })
  const textable = smsCapable(line.type) !== false
  const sms = textable ? await sendSms(phoneE164, smsBody) : ({ ok: false as const, error: `line_type_${line.type}` })
  if (!sms.ok) console.error("[landing-quote] sms " + (textable ? "failed" : "skipped"), { phoneE164, error: sms.error, lineType: line.type })
  if (leadId && supabase && line.type !== "unknown") {
    if (textable) await supabase.from("leads").update({ phone_line_type: line.type }).eq("id", leadId)
    else await supabase.from("leads").update({ phone_line_type: line.type, sms_blocked_at: new Date().toISOString(), sms_blocked_reason: blockReason(line) }).eq("id", leadId).is("sms_blocked_at", null)
  }

  {
    const lines = [
      `Your ${cityLabel} hibachi price: ${money(total)}`,
      `${guestsLine} · ${planLabel}${eventDate ? ` · ${dateLine}` : ""}`,
      ...(minimum ? [`That's ${minimum}.`] : []),
      travelFee
        ? `Includes about $${travelFee} travel from our West Covina location, confirmed from your address.`
        : travelPending
          ? `Travel: the first ${TRAVEL_FREE_RADIUS_MILES} miles from our West Covina location are free, then $1 per mile, confirmed from your address.`
          : `Travel is free within ${TRAVEL_FREE_RADIUS_MILES} miles of our West Covina location, confirmed from your address.`,
      "",
      ...(dayClosed ? [] : [lockLinkLine(depositUrl), LOCK_CHANGE_TERMS, ""]),
      "Included: chef, mobile teppanyaki grill, 2 proteins per guest, fried rice, vegetables, salad and the live show.",
      RENTALS_LINE,
      "If you have any questions, please reply to this email or text (213) 770-7788.",
    ]
    await sendCustomerEmail({
      to: email,
      subject: `Your ${cityLabel} hibachi quote: ${money(total)}`,
      text: lines.join("\n"),
      html: `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#3d2a1c">${lines
        .map((l) => (l ? `<p style="margin:0 0 8px">${escapeHtml(l).replace(depositUrl, `<a href="${depositUrl}">${depositUrl}</a>`)}</p>` : "<br>"))
        .join("")}</div>`,
    })
  }

  const workbench = leadId ? `${BASE_URL}/admin/leads?lead=${leadId}` : `${BASE_URL}/admin/leads`
  // A price check wakes nobody: the quote is on its way and the row is parked.
  if (priceCheck) {
    return NextResponse.json({ ok: true, leadId, smsDelivered: sms.ok, emailed: Boolean(email), total, weekday, depositUrl, priceCheck: true })
  }
  await sendSupportNotificationEmail({
    subject: `🔥 ${surfaceLabel} · ${cityName} · ${guestsLine} · ${money(total)} · ${phoneE164}`,
    text: [
      textable
        ? `Texted the price to ${phoneE164}${sms.ok ? "" : " (SMS FAILED: " + sms.error + ")"}${name ? ` · ${name}` : ""}.`
        : `${phoneE164} is a ${line.type}${line.carrier ? ` (${line.carrier})` : ""} - NO TEXT SENT, the quote went by email${email ? ` to ${email}` : ""}. Follow up by email or phone.${name ? ` · ${name}` : ""}`,
      `${guestsLine} · ${planLabel} · ${dateLine} · ${money(total)}${travelFee ? ` incl ~$${travelFee} travel` : ""}`,
      email ? `Email: ${email}` : "No email given.",
      `Source: ${source} · page ${pagePath}${attribution.gclid ? " · gclid" : ""}${attribution.oppref ? " · ChatGPT click" : ""}`,
      ...(notes ? [notes] : []),
      `Workbench: ${workbench}`,
      "Reply within 15 minutes (text or email) - the page promised it.",
    ].join("\n"),
    html: (textable
      ? `<p>Texted the estimate to <strong>${escapeHtml(phoneE164)}</strong>${sms.ok ? "" : ` <strong style="color:#b91c1c">(SMS FAILED: ${escapeHtml(sms.error)})</strong>`}.</p>
`
      : `<p><strong>${escapeHtml(phoneE164)}</strong> is a <strong>${escapeHtml(line.type)}</strong>${line.carrier ? ` (${escapeHtml(line.carrier)})` : ""} - <strong style="color:#b91c1c">no text sent</strong>; the quote went by email${email ? ` to ${escapeHtml(email)}` : ""}. Follow up by email or phone.</p>
`) + `<p>${escapeHtml(guestsLine)} · ${escapeHtml(planLabel)} · ${escapeHtml(dateLine)} · <strong>${money(total)}</strong>${travelFee ? ` incl ~$${travelFee} travel` : ""}</p>
<p>${email ? `Email: ${escapeHtml(email)}` : "No email given."}<br>Source: ${escapeHtml(source)} · page ${escapeHtml(pagePath)}${attribution.gclid ? " · gclid" : ""}${attribution.oppref ? " · ChatGPT click" : ""}</p>
${notes ? `<p>${escapeHtml(notes)}</p>` : ""}
<p><a href="${workbench}">Open in workbench</a> · <strong>Reply within 15 minutes</strong> (text or email) - the page promised it.</p>`,
  })

  return NextResponse.json({
    ok: true,
    leadId,
    smsDelivered: sms.ok,
    emailed: Boolean(email),
    total,
    weekday,
    depositUrl,
  })
}
