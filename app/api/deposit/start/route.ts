import { verifyAgreedTotal } from "@/lib/agreed-total"
import { encodeDeal, verifyDeal, type CustomDeal } from "@/lib/custom-deal"
import { NextRequest, NextResponse } from "next/server"
import type Stripe from "stripe"
import { normalizeRhBookingNumber } from "@/lib/booking-number"
import { sendSupportNotificationEmail, type OpsEmailDeliveryResult } from "@/lib/ops-notifications"
import { recordCheckoutStart } from "@/lib/checkout-struggle"
import { getStripeServerClient } from "@/lib/stripe-server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { isPlaceholderName } from "@/lib/leads"
import { findDepositLock } from "@/lib/deposit-lock"
import { closedDateMessage, isDateClosed } from "@/lib/closed-dates"
import { rateLimit, tooManyRequests } from "@/lib/rate-limit"
import { escapeHtml } from "@/lib/escape-html"
import { LOCK_DEPOSIT } from "@/config/pricing-rules"
import {
  DEPOSIT_PMC_ENV,
  buildLockCheckoutParams,
  depositPaymentMethodConfiguration,
  isPaymentMethodConfigurationError,
} from "@/lib/lock-deposit"
import { isPreBranchDeployment } from "@/lib/runtime-env"

export const runtime = "nodejs"

// Public, unauthenticated endpoint that creates a Stripe session, inserts a
// booking row, and sends an ops email on every hit - throttle per IP to block
// spam/cost-amplification abuse. No-ops until Upstash env vars are set.
const DEPOSIT_START_LIMIT = 8
const DEPOSIT_START_WINDOW_SECONDS = 60

type DepositStartPayload = {
  bookingId?: string
  leadId?: string
  agreedTotal?: number | string
  agreedSig?: string
  deal?: string
  dealSig?: string
  source?: string
  customerName?: string
  customerEmail?: string
  eventDate?: string
  eventTime?: string
  location?: string
  /** The town the link named, when the customer typed a street over it. */
  locationHint?: string
  adults?: number
  kids?: number
  tent10x10?: boolean
  estimateLow?: number
  estimateHigh?: number
  totalAmount?: number
  depositAmount?: number
  currency?: string
  utm_source?: string
  utm_medium?: string
  utm_campaign?: string
  utm_term?: string
  utm_content?: string
  gclid?: string
  wbraid?: string
  gbraid?: string
  fbclid?: string
  oppref?: string
  /** "Booking another party" door: skip the already-paid check. */
  another?: boolean | string
  /** Version of the party terms the customer ticked on /deposit/pay. */
  termsAccepted?: string
}

type NormalizedDepositStartPayload = {
  bookingId?: string
  leadId?: string
  /** Negotiated party total - present only when its signature checked out. */
  agreedTotal?: number
  /** The owner's per-party rules - present only when its signature checked out. */
  deal?: CustomDeal
  source?: string
  customerName?: string
  customerEmail?: string
  eventDate?: string
  eventTime?: string
  location?: string
  locationHint?: string
  adults?: number
  kids?: number
  tent10x10?: boolean
  estimateLow?: number
  estimateHigh?: number
  totalAmount?: number
  depositAmount?: number
  currency: string
  attribution: AttributionFields
  another: boolean
  termsAccepted?: string
}

type AttributionFields = {
  utm_source?: string
  utm_medium?: string
  utm_campaign?: string
  utm_term?: string
  utm_content?: string
  gclid?: string
  wbraid?: string
  gbraid?: string
  fbclid?: string
  oppref?: string
}

const CHECKOUT_SUCCESS_PATH = "/deposit/success"
const CHECKOUT_CANCEL_PATH = "/deposit/cancel"
const MAX_METADATA_LENGTH = 500
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ATTRIBUTION_COOKIE_NAME = "realhibachi_attribution"
const ATTRIBUTION_KEYS: Array<keyof AttributionFields> = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "gclid",
  "wbraid",
  "gbraid",
  "fbclid",
  "oppref",
]

function normalizeString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined
  }

  const trimmed = value.trim()
  if (!trimmed) {
    return undefined
  }

  return trimmed
}

function normalizeNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value
  }

  if (typeof value === "string") {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) {
      return parsed
    }
  }

  return undefined
}

function normalizeBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") {
    return value
  }

  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase()
    if (normalized === "true" || normalized === "yes" || normalized === "1") {
      return true
    }
    if (normalized === "false" || normalized === "no" || normalized === "0") {
      return false
    }
  }

  if (typeof value === "number") {
    if (value === 1) return true
    if (value === 0) return false
  }

  return undefined
}

function normalizeCurrency(value: unknown): string {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : ""
  return /^[a-z]{3}$/.test(normalized) ? normalized : "usd"
}

function normalizeAttributionValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function normalizeAttributionInput(value: Partial<AttributionFields> | undefined): AttributionFields {
  if (!value || typeof value !== "object") return {}
  return {
    utm_source: normalizeAttributionValue(value.utm_source),
    utm_medium: normalizeAttributionValue(value.utm_medium),
    utm_campaign: normalizeAttributionValue(value.utm_campaign),
    utm_term: normalizeAttributionValue(value.utm_term),
    utm_content: normalizeAttributionValue(value.utm_content),
    gclid: normalizeAttributionValue(value.gclid),
    fbclid: normalizeAttributionValue(value.fbclid),
    wbraid: normalizeAttributionValue(value.wbraid),
    gbraid: normalizeAttributionValue(value.gbraid),
    oppref: normalizeAttributionValue(value.oppref),
  }
}

function parseAttributionFromSearchParams(params: URLSearchParams): AttributionFields {
  return normalizeAttributionInput({
    utm_source: params.get("utm_source") ?? undefined,
    utm_medium: params.get("utm_medium") ?? undefined,
    utm_campaign: params.get("utm_campaign") ?? undefined,
    utm_term: params.get("utm_term") ?? undefined,
    utm_content: params.get("utm_content") ?? undefined,
    gclid: params.get("gclid") ?? undefined,
    fbclid: params.get("fbclid") ?? undefined,
    wbraid: params.get("wbraid") ?? undefined,
    gbraid: params.get("gbraid") ?? undefined,
    oppref: params.get("oppref") ?? undefined,
  })
}

function parseAttributionFromCookieHeader(cookieHeader: string | null): AttributionFields {
  if (!cookieHeader) return {}
  const cookieEntries = cookieHeader.split(";").map((part) => part.trim())
  const rawEntry = cookieEntries.find((entry) => entry.startsWith(`${ATTRIBUTION_COOKIE_NAME}=`))
  if (!rawEntry) return {}
  const rawValue = rawEntry.slice(`${ATTRIBUTION_COOKIE_NAME}=`.length)

  try {
    const decoded = decodeURIComponent(rawValue)
    const parsed = JSON.parse(decoded) as Record<string, unknown>
    return normalizeAttributionInput({
      utm_source: parsed.utm_source as string | undefined,
      utm_medium: parsed.utm_medium as string | undefined,
      utm_campaign: parsed.utm_campaign as string | undefined,
      utm_term: parsed.utm_term as string | undefined,
      utm_content: parsed.utm_content as string | undefined,
      gclid: parsed.gclid as string | undefined,
      fbclid: parsed.fbclid as string | undefined,
      wbraid: parsed.wbraid as string | undefined,
      gbraid: parsed.gbraid as string | undefined,
      oppref: parsed.oppref as string | undefined,
    })
  } catch {
    return {}
  }
}

function mergeAttributionSources(params: {
  cookie: AttributionFields
  payload: AttributionFields
  query: AttributionFields
}): AttributionFields {
  const merged: AttributionFields = {}
  for (const key of ATTRIBUTION_KEYS) {
    merged[key] = params.cookie[key] ?? params.payload[key] ?? params.query[key]
  }
  return normalizeAttributionInput(merged)
}

// "quote" is the current source; "quoteA"/"quoteB" are kept so in-flight
// sessions and already-issued deposit links keep prefilling after the
// /quoteA + /quoteB -> /quote consolidation.
// "workbench" marks deposit links sent by an agent from /admin/leads, so
// agent-assisted deposits stay distinguishable from self-serve in analytics.
const PREFILL_SOURCES = new Set(["quote", "quoteA", "quoteB", "estimation", "workbench"])

function isPrefillSource(source?: string): boolean {
  if (!source) return false
  return PREFILL_SOURCES.has(source)
}

function resolveBookingId(input: { bookingId?: string; source?: string }): string | undefined {
  if (isLikelyUuid(input.bookingId)) {
    return input.bookingId
  }

  const normalizedRhBookingId = normalizeRhBookingNumber(input.bookingId)
  if (normalizedRhBookingId) {
    if (isPrefillSource(input.source)) {
      return undefined
    }
    return normalizedRhBookingId
  }

  return input.bookingId
}

function buildNormalizedPayload(payload: DepositStartPayload): NormalizedDepositStartPayload {
  const source = normalizeString(payload.source)
  // A negotiated total only counts when staff signed it for this exact lead
  // and amount; anything else is dropped and the party is priced as usual.
  const leadIdForSig = isLikelyUuid(normalizeString(payload.leadId) ?? "") ? normalizeString(payload.leadId) : ""
  const agreedRaw = normalizeNumber(payload.agreedTotal)
  const agreedTotal =
    typeof agreedRaw === "number" && verifyAgreedTotal(leadIdForSig, agreedRaw, normalizeString(payload.agreedSig))
      ? Math.round(agreedRaw * 100) / 100
      : undefined

  // Same rule as the agreed total: the deal counts only when staff signed
  // it for this exact lead, so nobody can hand themselves free tables by
  // editing the link.
  const deal = verifyDeal(leadIdForSig, normalizeString(payload.deal), normalizeString(payload.dealSig)) ?? undefined
  const location = normalizeString(payload.location)
  const locationHint = normalizeString(payload.locationHint)

  return {
    agreedTotal,
    deal,
    bookingId: resolveBookingId({
      bookingId: normalizeString(payload.bookingId),
      source,
    }),
    // 线索工作台发出的订金链接带 lead_id,随 Stripe metadata 到 webhook,
    // 付款后自动把 lead 关联到 CRM 建出的订单。只收 UUID,防串进脏值。
    leadId: isLikelyUuid(normalizeString(payload.leadId) ?? "") ? normalizeString(payload.leadId) : undefined,
    source,
    customerName: normalizeString(payload.customerName),
    customerEmail: normalizeString(payload.customerEmail),
    eventDate: normalizeString(payload.eventDate),
    eventTime: normalizeString(payload.eventTime),
    location,
    // Lets the lock put a bare street line ("210 Georgina Avenue") in the
    // town it was quoted for (lib/lock-travel.ts).
    locationHint: locationHint && locationHint.toLowerCase() !== location?.toLowerCase() ? locationHint.slice(0, 120) : undefined,
    adults: normalizeNumber(payload.adults),
    kids: normalizeNumber(payload.kids),
    tent10x10: normalizeBoolean(payload.tent10x10),
    estimateLow: normalizeNumber(payload.estimateLow),
    estimateHigh: normalizeNumber(payload.estimateHigh),
    totalAmount: normalizeNumber(payload.totalAmount),
    depositAmount: normalizeNumber(payload.depositAmount),
    termsAccepted: normalizeString(payload.termsAccepted)?.slice(0, 20),
    currency: normalizeCurrency(payload.currency),
    another: payload.another === true || payload.another === "1" || payload.another === "true",
    attribution: normalizeAttributionInput({
      utm_source: payload.utm_source,
      utm_medium: payload.utm_medium,
      utm_campaign: payload.utm_campaign,
      utm_term: payload.utm_term,
      utm_content: payload.utm_content,
      gclid: payload.gclid,
      fbclid: payload.fbclid,
      wbraid: payload.wbraid,
      gbraid: payload.gbraid,
      oppref: payload.oppref,
    }),
  }
}

// Deposit links texted before 2026-09-19 carry no customer_name, so the page
// sends "Guest". When the link names a lead that has a real name, use it: it
// reaches Stripe metadata, the placeholder booking, the ops email and the
// success page. Best effort - a lookup failure keeps the payload as it came.
async function withLeadName(payload: NormalizedDepositStartPayload): Promise<NormalizedDepositStartPayload> {
  if (!payload.leadId || !isPlaceholderName(payload.customerName)) return payload
  try {
    const supabase = createServerSupabaseClient()
    if (!supabase) return payload
    const { data } = await supabase.from("leads").select("full_name").eq("id", payload.leadId).maybeSingle()
    const leadName = typeof data?.full_name === "string" ? data.full_name.trim() : ""
    return leadName && !isPlaceholderName(leadName) ? { ...payload, customerName: leadName } : payload
  } catch (error) {
    console.warn("[deposit/start] lead name lookup failed", error instanceof Error ? error.message : error)
    return payload
  }
}

// The placeholder-booking flow (every prefilled link: quote texts, workbench
// links, the quote page) has nothing but the payload to date the party by. A
// real booking row (UUID id) carries its own date and is left alone.
function missingDateProblem(payload: NormalizedDepositStartPayload): string | null {
  if (isLikelyUuid(payload.bookingId ?? "")) return null
  const date = payload.eventDate ?? ""
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "Please pick your party date first. That is the date the deposit locks."
  const todayLA = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date())
  if (date < todayLA) return "That date has already passed - pick the party date."
  return null
}

// A party already locked with a deposit does not get a second checkout - a
// restored Safari tab with a live pay button was one tap from a double
// charge (2026-09-20, RH-20260921-4337). The "another party" door
// (another=1) is the only way past this; the deposit page offers it.
async function alreadyLocked(payload: NormalizedDepositStartPayload) {
  if (payload.another) return null
  const lock = await findDepositLock({ leadId: payload.leadId, email: payload.customerEmail, eventDate: payload.eventDate })
  if (!lock.locked) return null
  return {
    locked: true as const,
    order_no: lock.matchedBy === "lead" ? lock.orderNo : undefined,
    event_date: lock.eventDate ?? undefined,
    event_time: lock.eventTime ?? undefined,
    manage_url: lock.manageUrl ?? undefined,
  }
}

function parseGetPayload(request: NextRequest): NormalizedDepositStartPayload {
  const params = request.nextUrl.searchParams

  return buildNormalizedPayload({
    bookingId: params.get("booking_id") ?? params.get("id") ?? undefined,
    leadId: params.get("lead_id") ?? undefined,
    another: params.get("another") ?? undefined,
    agreedTotal: params.get("agreed_total") ?? undefined,
    agreedSig: params.get("agreed_sig") ?? undefined,
    deal: params.get("deal") ?? undefined,
    dealSig: params.get("deal_sig") ?? undefined,
    source: params.get("source") ?? undefined,
    customerName: params.get("customer_name") ?? undefined,
    customerEmail: params.get("customer_email") ?? params.get("prefilled_email") ?? undefined,
    eventDate: params.get("event_date") ?? undefined,
    eventTime: params.get("event_time") ?? undefined,
    location: params.get("location") ?? undefined,
    locationHint: params.get("location_hint") ?? undefined,
    adults: params.get("adults") ?? undefined,
    kids: params.get("kids") ?? undefined,
    tent10x10: params.get("tent_10x10") ?? undefined,
    estimateLow: params.get("estimate_low") ?? undefined,
    estimateHigh: params.get("estimate_high") ?? undefined,
    totalAmount: params.get("total_amount") ?? undefined,
    depositAmount: params.get("deposit_amount") ?? undefined,
    currency: params.get("currency") ?? undefined,
    utm_source: params.get("utm_source") ?? undefined,
    utm_medium: params.get("utm_medium") ?? undefined,
    utm_campaign: params.get("utm_campaign") ?? undefined,
    utm_term: params.get("utm_term") ?? undefined,
    utm_content: params.get("utm_content") ?? undefined,
    gclid: params.get("gclid") ?? undefined,
    fbclid: params.get("fbclid") ?? undefined,
    wbraid: params.get("wbraid") ?? undefined,
    gbraid: params.get("gbraid") ?? undefined,
    oppref: params.get("oppref") ?? undefined,
  })
}

function buildResolvedAttribution(request: NextRequest, payload: NormalizedDepositStartPayload): AttributionFields {
  const fromCookie = parseAttributionFromCookieHeader(request.headers.get("cookie"))
  const fromPayload = payload.attribution
  const fromQuery = parseAttributionFromSearchParams(request.nextUrl.searchParams)
  return mergeAttributionSources({
    cookie: fromCookie,
    payload: fromPayload,
    query: fromQuery,
  })
}

function resolveOrigin(request: NextRequest): string {
  const configuredBaseUrl = process.env.NEXT_PUBLIC_BASE_URL?.trim()
  if (configuredBaseUrl) {
    try {
      return new URL(configuredBaseUrl).origin
    } catch {
      // fall back to request origin
    }
  }

  return request.nextUrl.origin
}

function metadataField(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined
  }

  const text = String(value).trim()
  if (!text) {
    return undefined
  }

  return text.slice(0, MAX_METADATA_LENGTH)
}

function buildMetadata(
  payload: NormalizedDepositStartPayload,
  depositAmount: number,
  currency: string,
  attribution: AttributionFields,
): Record<string, string> {
  const metadata: Record<string, string | undefined> = {
    booking_id: metadataField(payload.bookingId),
    lead_id: metadataField(payload.leadId),
    agreed_total: metadataField(payload.agreedTotal?.toFixed(2)),
    // Rules, not a number: the order system re-prices them per change.
    custom_deal: metadataField(payload.deal ? encodeDeal(payload.deal) : undefined),
    deposit_source: metadataField(payload.source),
    // 客人勾了哪一版派对条款（/deposit/pay，老板 2026-11-16）。
    terms: metadataField(payload.termsAccepted),
    customer_name: metadataField(payload.customerName),
    customer_email: metadataField(payload.customerEmail),
    event_date: metadataField(payload.eventDate),
    event_time: metadataField(payload.eventTime),
    location: metadataField(payload.location),
    location_hint: metadataField(payload.locationHint),
    adults: metadataField(payload.adults),
    kids: metadataField(payload.kids),
    tent_10x10: metadataField(payload.tent10x10),
    estimate_low: metadataField(payload.estimateLow),
    estimate_high: metadataField(payload.estimateHigh),
    total_amount: metadataField(payload.totalAmount),
    deposit_amount: metadataField(depositAmount.toFixed(2)),
    deposit_currency: metadataField(currency.toUpperCase()),
    utm_source: metadataField(attribution.utm_source),
    utm_medium: metadataField(attribution.utm_medium),
    utm_campaign: metadataField(attribution.utm_campaign),
    utm_term: metadataField(attribution.utm_term),
    utm_content: metadataField(attribution.utm_content),
    gclid: metadataField(attribution.gclid),
    fbclid: metadataField(attribution.fbclid),
    wbraid: metadataField(attribution.wbraid),
    gbraid: metadataField(attribution.gbraid),
    oppref: metadataField(attribution.oppref),
  }

  return Object.fromEntries(Object.entries(metadata).filter(([, value]) => value !== undefined)) as Record<string, string>
}

function buildSuccessUrl(origin: string, payload: NormalizedDepositStartPayload): string {
  const base = `${origin}${CHECKOUT_SUCCESS_PATH}?session_id={CHECKOUT_SESSION_ID}`
  const params = new URLSearchParams()

  // The success page remembers the paid party on the device under this id
  // (lib/deposit-marker), so a restored deposit tab shows "date locked".
  if (payload.leadId) {
    params.set("lead_id", payload.leadId)
  }

  if (payload.bookingId) {
    params.set("booking_id", payload.bookingId)
  }
  if (payload.source) {
    params.set("source", payload.source)
  }
  if (payload.customerName) {
    params.set("customer_name", payload.customerName)
  }
  if (payload.customerEmail) {
    params.set("customer_email", payload.customerEmail)
  }
  if (payload.eventDate) {
    params.set("event_date", payload.eventDate)
  }
  if (payload.eventTime) {
    params.set("event_time", payload.eventTime)
  }
  if (payload.location) {
    params.set("location", payload.location)
  }
  if (typeof payload.adults === "number" && Number.isFinite(payload.adults)) {
    params.set("adults", String(Math.max(0, Math.round(payload.adults))))
  }
  if (typeof payload.kids === "number" && Number.isFinite(payload.kids)) {
    params.set("kids", String(Math.max(0, Math.round(payload.kids))))
  }
  if (typeof payload.tent10x10 === "boolean") {
    params.set("tent_10x10", payload.tent10x10 ? "yes" : "no")
  }

  const suffix = params.toString()
  return suffix ? `${base}&${suffix}` : base
}

function buildCancelUrl(origin: string, payload: NormalizedDepositStartPayload): string {
  const params = new URLSearchParams()

  if (payload.bookingId) {
    params.set("booking_id", payload.bookingId)
  }
  if (payload.source) {
    params.set("source", payload.source)
  }

  return params.toString() ? `${origin}${CHECKOUT_CANCEL_PATH}?${params.toString()}` : `${origin}${CHECKOUT_CANCEL_PATH}`
}

function isLikelyEmail(email: string | undefined): email is string {
  if (!email) return false
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)
}

function isLikelyUuid(value: string | undefined): value is string {
  if (!value) return false
  return UUID_PATTERN.test(value)
}

function normalizePaymentIntentId(paymentIntent: Stripe.Checkout.Session["payment_intent"]): string | undefined {
  if (typeof paymentIntent === "string" && paymentIntent.trim()) {
    return paymentIntent
  }

  if (paymentIntent && typeof paymentIntent === "object" && "id" in paymentIntent) {
    const candidate = (paymentIntent as { id?: unknown }).id
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate
    }
  }

  return undefined
}

async function persistPendingDepositState(params: {
  payload: NormalizedDepositStartPayload
  attribution: AttributionFields
  sessionId: string
  paymentIntentId?: string
  depositAmount: number
}) {
  const supabase = createServerSupabaseClient()
  if (!supabase) {
    console.warn("[deposit/start] Unable to persist canonical pending state: Supabase is not configured.")
    return
  }

  const canonicalDepositAmount = Number(params.depositAmount.toFixed(2))
  const bookingId = params.payload.bookingId
  const updatePayload = {
    deposit_status: "pending",
    deposit_amount: canonicalDepositAmount,
    stripe_session_id: params.sessionId,
    payment_intent_id: params.paymentIntentId ?? null,
    utm_source: params.attribution.utm_source,
    utm_medium: params.attribution.utm_medium,
    utm_campaign: params.attribution.utm_campaign,
    utm_term: params.attribution.utm_term,
    utm_content: params.attribution.utm_content,
    gclid: params.attribution.gclid,
    wbraid: params.attribution.wbraid,
    gbraid: params.attribution.gbraid,
    oppref: params.attribution.oppref,
    updated_at: new Date().toISOString(),
  }

  if (isLikelyUuid(bookingId)) {
    const { error } = await supabase.from("bookings").update(updatePayload).eq("id", bookingId)
    if (error) {
      console.error("[deposit/start] Failed to persist canonical pending deposit state:", error)
    }
    return
  }

  const eventDate =
    params.payload.eventDate && /^\d{4}-\d{2}-\d{2}$/.test(params.payload.eventDate)
      ? params.payload.eventDate
      : new Date().toISOString().slice(0, 10)
  const eventTime = params.payload.eventTime || "TBD"
  const customerName = params.payload.customerName || "Guest"
  const customerEmail = isLikelyEmail(params.payload.customerEmail) ? params.payload.customerEmail : "unknown@example.com"
  const guestAdults = Number.isFinite(params.payload.adults) ? Math.max(0, Math.round(params.payload.adults as number)) : 0
  const guestKids = Number.isFinite(params.payload.kids) ? Math.max(0, Math.round(params.payload.kids as number)) : 0
  const totalCostRaw = Number.isFinite(params.payload.agreedTotal)
    ? Number(params.payload.agreedTotal)
    : Number.isFinite(params.payload.totalAmount)
    ? Number(params.payload.totalAmount)
    : Number.isFinite(params.payload.estimateHigh)
      ? Number(params.payload.estimateHigh)
      : canonicalDepositAmount
  // `bookings.total_cost` is bigint in current schema, so keep an integer value here.
  const totalCost = Math.round(Math.max(0, totalCostRaw))

  const markerParts = [
    "Auto-generated booking for deposit checkout",
    params.payload.bookingId ? `external_booking_id=${params.payload.bookingId}` : undefined,
    params.payload.source ? `deposit_source=${params.payload.source}` : undefined,
  ].filter(Boolean)

  // Address, ZIP and travel are placeholders until the lock completes: the
  // Stripe webhook then puts the address in "street, City, CA zip" form and
  // measures the travel (lib/lock-travel.ts). Abandoned checkouts keep these.
  const placeholderBooking: Record<string, unknown> = {
    full_name: customerName,
    email: customerEmail,
    phone: "TBD",
    address: params.payload.location || "TBD",
    zip_code: "00000",
    event_date: eventDate,
    event_time: eventTime,
    guest_adults: guestAdults,
    guest_kids: guestKids,
    price_adult: 0,
    price_kid: 0,
    travel_fee: 0,
    premium_proteins: [],
    add_ons: [],
    special_requests: markerParts.join(" | "),
    total_cost: totalCost,
    status: "pending",
    deposit: Math.round(canonicalDepositAmount),
    deposit_amount: canonicalDepositAmount,
    deposit_status: "pending",
    stripe_session_id: params.sessionId,
    payment_intent_id: params.paymentIntentId ?? null,
    utm_source: params.attribution.utm_source,
    utm_medium: params.attribution.utm_medium,
    utm_campaign: params.attribution.utm_campaign,
    utm_term: params.attribution.utm_term,
    utm_content: params.attribution.utm_content,
    gclid: params.attribution.gclid,
    wbraid: params.attribution.wbraid,
    gbraid: params.attribution.gbraid,
    oppref: params.attribution.oppref,
  }

  const { error } = await supabase.from("bookings").insert(placeholderBooking)
  if (error) {
    console.error("[deposit/start] Failed to insert placeholder booking for non-UUID deposit flow:", error, {
      bookingIdFromPayload: bookingId,
      sessionId: params.sessionId,
    })
  }
}

function formatUsd(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "N/A"
  }
  return `$${value.toFixed(2)}`
}

async function sendOpsLeadNotification(params: {
  payload: NormalizedDepositStartPayload
  attribution: AttributionFields
  sessionId: string
  depositAmount: number
  checkoutUrl: string
}): Promise<OpsEmailDeliveryResult> {
  const bookingRef = params.payload.bookingId ?? params.sessionId
  const source = params.payload.source ?? "deposit_pay"
  const estimateRange =
    typeof params.payload.estimateLow === "number" && typeof params.payload.estimateHigh === "number"
      ? `${formatUsd(params.payload.estimateLow)} - ${formatUsd(params.payload.estimateHigh)}`
      : "N/A"

  const text = [
    "New Real Hibachi lead reached deposit checkout.",
    `Booking Ref: ${bookingRef}`,
    `Stripe Session ID: ${params.sessionId}`,
    `Source: ${source}`,
    `Customer Name: ${params.payload.customerName ?? "N/A"}`,
    `Customer Email: ${params.payload.customerEmail ?? "N/A"}`,
    `Event Date: ${params.payload.eventDate ?? "N/A"}`,
    `Event Time: ${params.payload.eventTime ?? "N/A"}`,
    `Location: ${params.payload.location ?? "N/A"}`,
    `Guests: adults=${params.payload.adults ?? 0}, kids=${params.payload.kids ?? 0}`,
    `Estimate Range: ${estimateRange}`,
    `Deposit Amount: ${formatUsd(params.depositAmount)}`,
    `UTM Source: ${params.attribution.utm_source ?? "N/A"}`,
    `UTM Campaign: ${params.attribution.utm_campaign ?? "N/A"}`,
    `GCLID: ${params.attribution.gclid ?? "N/A"}`,
    `Checkout URL: ${params.checkoutUrl}`,
  ].join("\n")

  const html = [
    "<p>New Real Hibachi lead reached deposit checkout.</p>",
    `<p><strong>Booking Ref:</strong> ${bookingRef}</p>`,
    `<p><strong>Stripe Session ID:</strong> ${params.sessionId}</p>`,
    `<p><strong>Source:</strong> ${escapeHtml(source)}</p>`,
    `<p><strong>Customer Name:</strong> ${escapeHtml(params.payload.customerName ?? "N/A")}</p>`,
    `<p><strong>Customer Email:</strong> ${escapeHtml(params.payload.customerEmail ?? "N/A")}</p>`,
    `<p><strong>Event Date:</strong> ${escapeHtml(params.payload.eventDate ?? "N/A")}</p>`,
    `<p><strong>Event Time:</strong> ${escapeHtml(params.payload.eventTime ?? "N/A")}</p>`,
    `<p><strong>Location:</strong> ${escapeHtml(params.payload.location ?? "N/A")}</p>`,
    `<p><strong>Guests:</strong> adults=${params.payload.adults ?? 0}, kids=${params.payload.kids ?? 0}</p>`,
    `<p><strong>Estimate Range:</strong> ${estimateRange}</p>`,
    `<p><strong>Deposit Amount:</strong> ${formatUsd(params.depositAmount)}</p>`,
    `<p><strong>UTM Source:</strong> ${params.attribution.utm_source ?? "N/A"}</p>`,
    `<p><strong>UTM Campaign:</strong> ${params.attribution.utm_campaign ?? "N/A"}</p>`,
    `<p><strong>GCLID:</strong> ${params.attribution.gclid ?? "N/A"}</p>`,
    `<p><strong>Checkout URL:</strong> <a href="${params.checkoutUrl}">${params.checkoutUrl}</a></p>`,
  ].join("")

  const result = await sendSupportNotificationEmail({
    subject: `Lead Trigger: Deposit Checkout Started (${bookingRef})`,
    text,
    html,
    replyTo: params.payload.customerEmail,
  })

  if (!result.delivered && result.skippedReason !== "development_mode_logged") {
    console.error("[deposit/start] Lead notification email was not delivered:", {
      bookingRef,
      sessionId: params.sessionId,
      error: result.error,
      skippedReason: result.skippedReason,
    })
  }

  // Write the attempt to the lead timeline, and shout when the same person
  // keeps landing back here - someone stuck on Stripe is invisible to us
  // otherwise. Both checkout entry points come through this function.
  await recordCheckoutStart({
    leadId: params.payload.leadId,
    sessionId: params.sessionId,
    customerName: params.payload.customerName,
    customerEmail: params.payload.customerEmail,
    eventDate: params.payload.eventDate,
    location: params.payload.location,
    checkoutUrl: params.checkoutUrl,
  })

  return result
}

async function createCheckoutSession(
  request: NextRequest,
  payload: NormalizedDepositStartPayload,
  attribution: AttributionFields,
): Promise<{
  session: Stripe.Checkout.Session
  checkoutUrl: string
  depositAmount: number
  paymentIntentId?: string
}> {
  const stripe = getStripeServerClient()
  const origin = resolveOrigin(request)
  const currency = payload.currency
  // Owner 2026-12-01, bookings made from 2026-12-02: the lock charges a $99
  // deposit that comes off the party total, and saves the same card to the
  // Stripe Customer for later charges (the late-cancel fee, the bill after the
  // party). The webhook records the $99 as a paid deposit and keeps the card
  // where the card-on-file lock (D-1006-04, setup mode, $0) kept it, so the
  // booking row, CRM order, invoice balance, ledger and GA value all read it.
  // Terms and the wallet switch: lib/lock-deposit.ts.
  const depositAmount = LOCK_DEPOSIT
  const metadata = buildMetadata(payload, depositAmount, currency, attribution)

  const customer = await stripe.customers.create({
    email: isLikelyEmail(payload.customerEmail) ? payload.customerEmail : undefined,
    name: payload.customerName && !isPlaceholderName(payload.customerName) ? payload.customerName : undefined,
    metadata: Object.fromEntries(
      Object.entries({ lead_id: payload.leadId, booking_id: payload.bookingId, deposit_source: payload.source }).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 0,
      ),
    ),
  })

  // Card only, which switches off Stripe's dynamic payment methods and with
  // them Link (owner 2026-09-24). Link cost us two customers in two days: a
  // Temecula customer needed five tries to pay $19.90, and Caleb got a
  // "payment declined, a backup will be charged in 24 hours" email for a
  // deposit he had already paid. Apple Pay and Google Pay ride on "card", so
  // card-only alone does not hide them; on this checkout they are hidden by a
  // payment method configuration (cards only) once STRIPE_DEPOSIT_PMC_ID names
  // it (owner 2026-12-01: a real card number, so the later charges go through).
  // The phone is not asked at Stripe: the lead already carries the number and
  // the webhook backfills it from there.
  const paymentMethodConfiguration = depositPaymentMethodConfiguration(process.env, isPreBranchDeployment())
  if (!paymentMethodConfiguration) {
    console.warn(`[deposit/start] ${DEPOSIT_PMC_ENV} is not set: Apple Pay and Google Pay still show on the lock checkout.`)
  }
  const lockParams = (pmc: string | null) =>
    buildLockCheckoutParams({
      customerId: customer.id,
      currency,
      successUrl: buildSuccessUrl(origin, payload),
      cancelUrl: buildCancelUrl(origin, payload),
      metadata,
      eventDate: payload.eventDate,
      paymentMethodConfiguration: pmc,
    })
  let session: Stripe.Checkout.Session
  try {
    session = await stripe.checkout.sessions.create(lockParams(paymentMethodConfiguration))
  } catch (error) {
    // A configuration Stripe refuses (deleted, the other mode's id) must not stop a booking: this
    // checkout opens card-only the old way, wallets included, and the log says why.
    if (!paymentMethodConfiguration || !isPaymentMethodConfigurationError(error)) throw error
    console.error(`[deposit/start] Stripe refused ${DEPOSIT_PMC_ENV}; this lock opened card-only, Apple Pay and Google Pay included.`, {
      paymentMethodConfiguration,
      error: error instanceof Error ? error.message : String(error),
    })
    session = await stripe.checkout.sessions.create(lockParams(null))
  }

  if (!session.url) {
    throw new Error("Stripe Checkout session was created without a redirect URL.")
  }

  return {
    session,
    checkoutUrl: session.url,
    depositAmount,
    paymentIntentId: normalizePaymentIntentId(session.payment_intent),
  }
}

export async function POST(request: NextRequest) {
  const limit = await rateLimit("deposit-start", request, DEPOSIT_START_LIMIT, DEPOSIT_START_WINDOW_SECONDS)
  if (!limit.ok) {
    const { status, body } = tooManyRequests()
    return NextResponse.json(body, { status })
  }

  let rawPayload: unknown

  try {
    rawPayload = await request.json()
  } catch {
    return NextResponse.json({ success: false, error: "Invalid request body." }, { status: 400 })
  }

  const payload = await withLeadName(buildNormalizedPayload((rawPayload ?? {}) as DepositStartPayload))
  // A prefilled link without a date used to be filed under today's date
  // (2026-09-27: Esme's Friday party landed on a Monday, with a Mon-Thu
  // discount on the invoice). The page asks for the date now; a client that
  // still sends none is told so instead of getting a made-up booking.
  const dateProblem = missingDateProblem(payload)
  if (dateProblem) {
    return NextResponse.json({ success: false, error: dateProblem }, { status: 400, headers: { "Cache-Control": "no-store" } })
  }
  const locked = await alreadyLocked(payload)
  if (locked) {
    return NextResponse.json(
      { success: false, error: "This date is already locked with a deposit on file.", ...locked },
      { status: 409, headers: { "Cache-Control": "no-store" } },
    )
  }
  // A day the owner closed takes no new bookings (lib/closed-dates.ts). Checked
  // after the lock: a party already booked that day still opens as locked.
  if (await isDateClosed(createServerSupabaseClient(), payload.eventDate)) {
    return NextResponse.json(
      { success: false, error: closedDateMessage(payload.eventDate!), closedDate: true },
      { status: 409, headers: { "Cache-Control": "no-store" } },
    )
  }
  const attribution = buildResolvedAttribution(request, payload)

  try {
    const { session, checkoutUrl, depositAmount, paymentIntentId } = await createCheckoutSession(request, payload, attribution)
    await persistPendingDepositState({
      payload,
      attribution,
      sessionId: session.id,
      paymentIntentId,
      depositAmount,
    })
    const opsNotification = await sendOpsLeadNotification({
      payload,
      attribution,
      sessionId: session.id,
      depositAmount,
      checkoutUrl,
    })

    return NextResponse.json({
      success: true,
      checkoutUrl,
      sessionId: session.id,
      opsNotification,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to start Stripe Checkout."
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}

export async function GET(request: NextRequest) {
  const limit = await rateLimit("deposit-start", request, DEPOSIT_START_LIMIT, DEPOSIT_START_WINDOW_SECONDS)
  if (!limit.ok) {
    const { status, body } = tooManyRequests()
    return NextResponse.json(body, { status })
  }

  const payload = await withLeadName(parseGetPayload(request))
  if (missingDateProblem(payload)) {
    // Direct links without a date land on the deposit page, which asks for it.
    const q = new URLSearchParams(request.nextUrl.searchParams)
    return NextResponse.redirect(`${resolveOrigin(request)}/deposit/pay?${q.toString()}`, 302)
  }
  if (await alreadyLocked(payload)) {
    // Direct links land on the deposit page, which shows the locked state.
    const q = new URLSearchParams(request.nextUrl.searchParams)
    const prefilledEmail = q.get("prefilled_email")
    if (!q.get("customer_email") && prefilledEmail) q.set("customer_email", prefilledEmail)
    return NextResponse.redirect(`${resolveOrigin(request)}/deposit/pay?${q.toString()}`, 302)
  }
  if (await isDateClosed(createServerSupabaseClient(), payload.eventDate)) {
    // A closed day: the deposit page asks the server again and shows why.
    const q = new URLSearchParams(request.nextUrl.searchParams)
    return NextResponse.redirect(`${resolveOrigin(request)}/deposit/pay?${q.toString()}`, 302)
  }
  const attribution = buildResolvedAttribution(request, payload)

  try {
    const { session, checkoutUrl, depositAmount, paymentIntentId } = await createCheckoutSession(request, payload, attribution)
    await persistPendingDepositState({
      payload,
      attribution,
      sessionId: session.id,
      paymentIntentId,
      depositAmount,
    })
    const opsNotification = await sendOpsLeadNotification({
      payload,
      attribution,
      sessionId: session.id,
      depositAmount,
      checkoutUrl,
    })
    if (!opsNotification.delivered && opsNotification.skippedReason !== "development_mode_logged") {
      console.warn("[deposit/start] GET flow continued without confirmed ops email delivery:", {
        sessionId: session.id,
        error: opsNotification.error,
        skippedReason: opsNotification.skippedReason,
      })
    }

    return NextResponse.redirect(checkoutUrl, 302)
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to start Stripe Checkout."
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}
