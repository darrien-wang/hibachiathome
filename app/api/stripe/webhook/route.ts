import { NextRequest, NextResponse } from "next/server"
import type Stripe from "stripe"
import { quotedBeforeLadderClosed, quotedBeforeTierClosed } from "@/config/pricing-rules"
import { sendEmail } from "@/lib/email/send-email"
import { createServerSupabaseClient } from "@/lib/supabase"
import { getStripeServerClient } from "@/lib/stripe-server"
import { resolveStripeWebhookSecret } from "@/lib/stripe-env"
import {
  buildBalancePaidEventEnvelope,
  buildDepositPaidEventEnvelope,
  buildPaymentRefundedEventEnvelope,
  type CrmBookingSnapshot,
  type CrmCardOnFile,
} from "@/lib/crm-integration"
import { deliverCrmOutboxRecord, enqueueCrmOutboxEvent } from "@/lib/crm-outbox"
import { decodeDeal } from "@/lib/custom-deal"
import { escapeHtml } from "@/lib/escape-html"
import { quotedTravel, resolveLockTravel, type LockTravel } from "@/lib/lock-travel"
import { normalizeRhBookingNumber } from "@/lib/booking-number"
import { trackDepositCompletedServer } from "@/lib/ga4-measurement-protocol"
import { isChatgptCapiConfigured, sendChatgptDepositConversion } from "@/lib/chatgpt-ads-capi"
import { isOpsEmailEffectivelyHandled, sendSupportNotificationEmail, type OpsEmailDeliveryResult, customerMailFrom, customerMailbox } from "@/lib/ops-notifications"
import { handlePaymentFailure, isPaymentFailureEvent } from "@/lib/payment-failure"
import { LOCK_CHANGE_TERMS, describeSavedCard, lockBookingUpdate, savedCardFromPaymentIntent } from "@/lib/lock-deposit"
import { saveBalanceCardToOrder } from "@/lib/saved-card-checkout"
import { ledgerProjection, type LedgerRow } from "@/lib/payment-ledger"
import { recomputePaidGratuity, stripeSessionTipFetcher, tipFromMetadata } from "@/lib/paid-gratuity"
import { getRuntimeEnvironmentTag, isPreBranchDeployment, shouldSuppressExternalNotifications } from "@/lib/runtime-env"

export const runtime = "nodejs"

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
const ATTRIBUTION_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "wbraid", "gbraid", "oppref"] as const

type AttributionFields = {
  utm_source?: string
  utm_medium?: string
  utm_campaign?: string
  utm_term?: string
  utm_content?: string
  gclid?: string
  wbraid?: string
  gbraid?: string
  oppref?: string
}

type NotificationDeliveryResult = {
  attempted: boolean
  delivered: boolean
  skippedReason?: string
  error?: string
  providerMessageId?: string
  provider?: string
}

type SmsProviderPreference = "auto" | "sendly" | "twilio"

function asContactPhone(value: unknown): string | undefined {
  const text = asNonEmptyString(value)
  if (!text) {
    return undefined
  }

  const lowered = text.toLowerCase()
  if (lowered === "tbd" || lowered === "n/a" || lowered === "na" || lowered === "unknown") {
    return undefined
  }

  return text
}

// "TBD" is what the deposit page sends for "Not sure yet"; older links sent
// nothing. Either way the party has a date but no start time yet.
function isTimeUnknown(value: unknown): boolean {
  const v = asNonEmptyString(value)
  return !v || /^(tbd|n\/a|none)$/i.test(v)
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined
  }

  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

// Quote-flow deposits create the booking BEFORE Stripe ever asks the payer
// for contact info, using these placeholders. They must never beat the real
// identity Stripe collects at checkout (customer_details) in any fallback
// chain, and they get overwritten on the booking once payment lands.
const PLACEHOLDER_EMAILS = new Set(["unknown@example.com", "n/a"])
const PLACEHOLDER_NAMES = new Set(["guest", "n/a"])

function asRealEmail(value: unknown): string | undefined {
  const s = asNonEmptyString(value)
  return s && !PLACEHOLDER_EMAILS.has(s.toLowerCase()) ? s : undefined
}

function asRealName(value: unknown): string | undefined {
  const s = asNonEmptyString(value)
  return s && !PLACEHOLDER_NAMES.has(s.toLowerCase()) ? s : undefined
}

function asRealPhone(value: unknown): string | undefined {
  const s = asNonEmptyString(value)
  return s && s.toUpperCase() !== "TBD" ? s : undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined
  }
  return value as Record<string, unknown>
}

function buildSuppressedNotificationResult(reason: string): NotificationDeliveryResult {
  return {
    attempted: false,
    delivered: false,
    skippedReason: reason,
  }
}

function parseExternalBookingIdMarker(value: string | null | undefined): string | undefined {
  const text = asNonEmptyString(value)
  if (!text) return undefined
  const match = text.match(/(?:^|\|)\s*external_booking_id\s*=\s*([A-Za-z0-9-]+)\s*(?:\||$)/i)
  if (!match) return undefined
  return asNonEmptyString(match[1])
}

function extractCrmOrderNoFromResponseBody(value: unknown): string | undefined {
  const direct = asRecord(value)
  if (!direct) return undefined

  const fromTopLevel = normalizeRhBookingNumber(asNonEmptyString(direct.order_no))
  if (fromTopLevel) return fromTopLevel

  const data = asRecord(direct.data)
  const fromData = normalizeRhBookingNumber(asNonEmptyString(data?.order_no))
  if (fromData) return fromData

  return undefined
}

function extractCrmOrderIdFromResponseBody(value: unknown): string | undefined {
  const direct = asRecord(value)
  if (!direct) return undefined
  const fromTopLevel = asNonEmptyString(direct.order_id)
  if (fromTopLevel) return fromTopLevel
  const data = asRecord(direct.data)
  return asNonEmptyString(data?.order_id)
}

// 显式 lead↔order 关联:订金链接把 lead_id 放进 Stripe metadata,付款后
// CRM 建单返回 order_id,这里把 lead_id 落到 orders.source_metadata 并把
// 线索标 won——两个工作台从此靠外键互跳,不再靠联系方式模糊拼。
async function linkLeadToOrder(
  supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>,
  params: { leadId: string; orderId: string; orderNo?: string; eventTimeUnknown?: boolean },
): Promise<void> {
  try {
    const { data: existing } = await supabase
      .from("orders")
      .select("source_metadata")
      .eq("id", params.orderId)
      .maybeSingle()
    const mergedMetadata = {
      ...((existing?.source_metadata as Record<string, unknown>) ?? {}),
      lead_id: params.leadId,
      lead_link_method: "deposit_metadata",
      lead_linked_at: new Date().toISOString(),
      // "Not sure yet" on the deposit page: event_start carries a default
      // clock time, so the order itself must say the time is still open
      // (workbench badge, desk card, the confirmation text's follow-up).
      ...(params.eventTimeUnknown ? { event_time_tbd: true } : {}),
    }
    await supabase.from("orders").update({ source_metadata: mergedMetadata }).eq("id", params.orderId)
    await supabase.from("order_events").insert({
      order_id: params.orderId,
      actor: "integration",
      action: "lead_linked",
      metadata: { lead_id: params.leadId, method: "deposit_metadata", order_no: params.orderNo ?? null },
    })
    await supabase
      .from("leads")
      .update({ status: "won", updated_at: new Date().toISOString() })
      .eq("id", params.leadId)
      .neq("status", "won")
  } catch (error) {
    console.warn("[stripe/webhook] lead-order linkage failed (non-fatal):", {
      leadId: params.leadId,
      orderId: params.orderId,
      error: error instanceof Error ? error.message : "unknown",
    })
  }
}

function resolvePreferredBookingNumber(params: {
  crmAssignedOrderNo?: string | null
  updatedBookingId?: string | null
  bookingSnapshotId?: string | null
  sessionBookingId?: string | null
  clientReferenceId?: string | null
  specialRequests?: string | null
}): string | undefined {
  const fromCrm = normalizeRhBookingNumber(params.crmAssignedOrderNo)
  if (fromCrm) return fromCrm

  const fromSession = normalizeRhBookingNumber(params.sessionBookingId)
  if (fromSession) return fromSession

  const fromMarker = normalizeRhBookingNumber(parseExternalBookingIdMarker(params.specialRequests))
  if (fromMarker) return fromMarker

  const fromClientReference = normalizeRhBookingNumber(params.clientReferenceId)
  if (fromClientReference) return fromClientReference

  const fromUpdatedBooking = normalizeRhBookingNumber(params.updatedBookingId)
  if (fromUpdatedBooking) return fromUpdatedBooking

  const fromBookingSnapshot = normalizeRhBookingNumber(params.bookingSnapshotId)
  if (fromBookingSnapshot) return fromBookingSnapshot

  return (
    asNonEmptyString(params.sessionBookingId) ??
    asNonEmptyString(params.updatedBookingId) ??
    asNonEmptyString(params.bookingSnapshotId) ??
    asNonEmptyString(params.clientReferenceId)
  )
}

function isLikelyEmail(value: string | undefined): value is string {
  if (!value) return false
  return EMAIL_PATTERN.test(value)
}

function normalizeSmsPhone(value: string | undefined): string | undefined {
  const raw = asNonEmptyString(value)
  if (!raw) {
    return undefined
  }

  if (raw.startsWith("+")) {
    const normalized = `+${raw.slice(1).replace(/\D+/g, "")}`
    return normalized.length > 1 ? normalized : undefined
  }

  const digits = raw.replace(/\D+/g, "")
  if (digits.length === 10) {
    return `+1${digits}`
  }
  if (digits.length === 11 && digits.startsWith("1")) {
    return `+${digits}`
  }

  return undefined
}

// Preferred link form: a stable order key minted by the invoice app, so
// the SMS carries /order?key=ok_... instead of raw contact params. Falls
// back to the parameter link if the key API is unreachable.
async function buildOrderKeyLink(params: {
  baseUrl?: string
  bookingId?: string
  email?: string
  phone?: string
}): Promise<string | undefined> {
  const baseUrl = asNonEmptyString(params.baseUrl)
  if (baseUrl && (params.bookingId || params.email || params.phone)) {
    try {
      const origin = new URL(baseUrl).origin
      const res = await fetch(`${origin}/api/order-key`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          externalOrderId: asNonEmptyString(params.bookingId),
          email: asNonEmptyString(params.email),
          phone: asNonEmptyString(params.phone),
        }),
        signal: AbortSignal.timeout(6000),
      })
      const data = (await res.json()) as { ok?: boolean; id?: string }
      if (res.ok && data?.ok && data.id) {
        const url = new URL(baseUrl)
        url.searchParams.set("key", data.id)
        url.searchParams.set("surface", "deposit_webhook_notification")
        return url.toString()
      }
    } catch (error) {
      console.warn("[stripe/webhook] order-key mint failed; falling back to param link:", {
        error: error instanceof Error ? error.message : "unknown",
      })
    }
  }
  return buildInvoiceSelfServiceLink(params)
}

function buildInvoiceSelfServiceLink(params: {
  baseUrl?: string
  bookingId?: string
  email?: string
  phone?: string
}): string | undefined {
  const baseUrl = asNonEmptyString(params.baseUrl)
  const bookingId = asNonEmptyString(params.bookingId)
  const email = asNonEmptyString(params.email)
  const phone = asNonEmptyString(params.phone)

  if (!baseUrl || (!bookingId && !email && !phone)) {
    return undefined
  }

  try {
    const url = new URL(baseUrl)
    if (bookingId) {
      url.searchParams.set("booking_id", bookingId)
    }
    if (email) {
      url.searchParams.set("email", email)
    }
    if (phone) {
      url.searchParams.set("phone", phone)
    }
    url.searchParams.set("surface", "deposit_webhook_notification")
    return url.toString()
  } catch (error) {
    console.warn("[stripe/webhook] Invalid INVOICE_SELF_SERVICE_BASE_URL; customer notification link skipped:", {
      error: error instanceof Error ? error.message : "invalid_invoice_base_url",
    })
    return undefined
  }
}

// The card-on-file lock's words (D-1006-04, $0): a setup-mode session opened before 2026-12-02 can still finish.
const LEGACY_CARD_ON_FILE_EMAIL_LEAD = "Your date is locked with Real Hibachi. Your card is on file with Stripe and nothing was charged today. You pay on the day. Your total is the cash price; card, Venmo or Zelle add fees, and your invoice shows each total."
const legacyCardOnFileSmsStatus = (bookingId: string) => `Real Hibachi: your date is locked and booking ${bookingId} is confirmed - nothing was charged today.`

/** "$190", "$9.90". */
function dollarsText(amount: number): string {
  return `$${Number.isInteger(amount) ? amount : amount.toFixed(2)}`
}

/** The lock deposit's line in the confirmation (owner 2026-12-01): what was paid and where it goes. */
function depositPaidLine(depositAmount?: number): string {
  const amount = typeof depositAmount === "number" && Number.isFinite(depositAmount) && depositAmount > 0 ? `${dollarsText(depositAmount)} ` : ""
  return `Your ${amount}deposit is paid and comes off your total.`
}

async function sendDepositConfirmationEmail(params: {
  /** Locked with a card on file, nothing charged (D-1006-04): the copy says so. */
  cardOnFile?: boolean
  /** Dollars paid at the lock (the $9.90 deposit from 2026-12-02); unused for a card on file. */
  depositAmount?: number
  recipientEmail?: string
  bookingId?: string
  selfServiceLink?: string
}): Promise<NotificationDeliveryResult> {
  const recipientEmail = asNonEmptyString(params.recipientEmail)
  if (!recipientEmail || !isLikelyEmail(recipientEmail)) {
    return {
      attempted: false,
      delivered: false,
      skippedReason: "missing_or_invalid_email",
    }
  }

  const bookingId = asNonEmptyString(params.bookingId)
  if (!bookingId) {
    return {
      attempted: false,
      delivered: false,
      skippedReason: "missing_booking_id",
    }
  }

  const selfServiceLink = asNonEmptyString(params.selfServiceLink)
  if (!selfServiceLink) {
    return {
      attempted: false,
      delivered: false,
      skippedReason: "missing_self_service_link",
    }
  }

  const subject = `Real Hibachi: your date is locked (booking ${bookingId})`
  // A session opened before 2026-12-02 can still finish in setup mode: it keeps the card-on-file words.
  const lead = params.cardOnFile
    ? LEGACY_CARD_ON_FILE_EMAIL_LEAD
    : `Your date is locked with Real Hibachi. ${depositPaidLine(params.depositAmount)} You pay the rest on the day. Your total is the cash price; card, Venmo or Zelle add fees, and your invoice shows each total. ${LOCK_CHANGE_TERMS}`
  const text = [
    lead,
    `Booking Number: ${bookingId}`,
    `Update invoice details here: ${selfServiceLink}`,
    "If you need help, please reply to this email.",
  ].join("\n")
  const html = [
    `<p>${lead}</p>`,
    `<p><strong>Booking Number:</strong> ${bookingId}</p>`,
    `<p><a href=\"${selfServiceLink}\">Update invoice details</a></p>`,
    "<p>If you need help, please reply to this email.</p>",
  ].join("")

  const result = await sendEmail({
    from: customerMailFrom(),
    replyTo: customerMailbox(),
    to: recipientEmail,
    subject,
    text,
    html,
  })

  if (!result.ok) {
    return result.configured
      ? { attempted: true, delivered: false, error: result.error }
      : { attempted: false, delivered: false, skippedReason: "email_not_configured" }
  }

  return {
    attempted: true,
    delivered: true,
    provider: result.provider,
    providerMessageId: result.providerMessageId,
  }
}

async function sendDepositConfirmationSms(params: {
  /** Locked with a card on file, nothing charged (D-1006-04): the copy says so. */
  cardOnFile?: boolean
  /** Dollars paid at the lock (the $9.90 deposit from 2026-12-02); unused for a card on file. */
  depositAmount?: number
  recipientPhone?: string
  bookingId?: string
  selfServiceLink?: string
  /** The date is locked but the customer picked "Not sure yet" for the start time: ask for it in the same text. */
  timeUnknown?: boolean
}): Promise<NotificationDeliveryResult> {
  const timeUnknown = Boolean(params.timeUnknown)
  const recipientPhone = normalizeSmsPhone(params.recipientPhone)
  if (!recipientPhone) {
    return {
      attempted: false,
      delivered: false,
      skippedReason: "missing_or_invalid_phone",
    }
  }

  const bookingId = asNonEmptyString(params.bookingId)
  if (!bookingId) {
    return {
      attempted: false,
      delivered: false,
      skippedReason: "missing_booking_id",
    }
  }

  const selfServiceLink = asNonEmptyString(params.selfServiceLink)
  if (!selfServiceLink) {
    return {
      attempted: false,
      delivered: false,
      skippedReason: "missing_self_service_link",
    }
  }

  const lock = { recipientPhone, bookingId, selfServiceLink, timeUnknown, cardOnFile: params.cardOnFile, depositAmount: params.depositAmount }
  const preference = getSmsProviderPreference()
  if (preference === "sendly") {
    return sendDepositConfirmationSmsViaSendly(lock)
  }
  if (preference === "twilio") {
    return sendDepositConfirmationSmsViaTwilio(lock)
  }

  const sendly = await sendDepositConfirmationSmsViaSendly(lock)
  if (sendly.delivered || sendly.attempted) {
    return sendly
  }

  const twilio = await sendDepositConfirmationSmsViaTwilio(lock)
  if (twilio.delivered || twilio.attempted) {
    return twilio
  }

  return {
    attempted: false,
    delivered: false,
    skippedReason: "no_sms_provider_configured",
  }
}

function getSmsProviderPreference(): SmsProviderPreference {
  const value = asNonEmptyString(process.env.SMS_PROVIDER)?.toLowerCase()
  if (value === "sendly" || value === "twilio" || value === "auto") {
    return value
  }
  return "auto"
}

const TIME_FOLLOW_UP = " Please reply with your start time and we'll add it."
// Owner 2026-11-19 (D-1119-05): the booking text says plainly that the total has
// no gratuity in it. Customers who only ever saw one number added a flat tip on
// top of it (D-1031-04); 20% is the customary rate the invoice's table starts at.
const GRATUITY_LINE = "Gratuity isn't included in your total; 20% is customary, and all of it goes to your chef."
// Owner 2026-11-20 (D-1120-05): every booking says once that the total is the cash
// price. Card adds sales tax and processing, Venmo or Zelle to the chef adds 4%, and
// the invoice shows each total; Dorice's 11/20 party was told only "$718.80".
const CASH_LINE = "That total is the cash price; card, Venmo or Zelle add fees, and your invoice shows each one."
const REPLY_LINE = " You're welcome to reply to this text any time with questions."

/**
 * The lock confirmation text. From 2026-12-02 the lock is a paid $9.90 deposit and the text says so; a
 * setup-mode session opened before then keeps the card-on-file words (D-1006-04). Twilio's adds REPLY_LINE.
 */
function depositConfirmationSmsText(params: {
  cardOnFile?: boolean
  depositAmount?: number
  bookingId: string
  selfServiceLink: string
  timeUnknown?: boolean
  replyLine?: boolean
}): string {
  const status = params.cardOnFile
    ? legacyCardOnFileSmsStatus(params.bookingId)
    : `Real Hibachi: your date is locked and booking ${params.bookingId} is confirmed. ${depositPaidLine(params.depositAmount)}`
  return `${status} Please add your menu and party details here: ${params.selfServiceLink} ${GRATUITY_LINE} ${CASH_LINE}${params.replyLine ? REPLY_LINE : ""}${params.timeUnknown ? TIME_FOLLOW_UP : ""}`
}

async function sendDepositConfirmationSmsViaSendly(params: {
  /** Locked with a card on file, nothing charged (D-1006-04): the copy says so. */
  cardOnFile?: boolean
  depositAmount?: number
  recipientPhone: string
  bookingId: string
  selfServiceLink: string
  timeUnknown?: boolean
}): Promise<NotificationDeliveryResult> {
  const apiKey = asNonEmptyString(process.env.SENDLY_API_KEY)
  const endpoint = asNonEmptyString(process.env.SENDLY_API_URL) ?? "https://sendly.live/api/v1/messages"

  if (!apiKey) {
    return {
      attempted: false,
      delivered: false,
      skippedReason: "sendly_not_configured",
    }
  }

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        to: params.recipientPhone,
        text: depositConfirmationSmsText(params),
      }),
      cache: "no-store",
    })

    const payload = (await response.json().catch(() => null)) as { id?: unknown; message?: unknown; error?: unknown } | null
    if (!response.ok) {
      return {
        attempted: true,
        delivered: false,
        error:
          asNonEmptyString(payload?.message) ??
          asNonEmptyString(payload?.error) ??
          `sendly_http_${response.status}`,
      }
    }

    return {
      attempted: true,
      delivered: true,
      providerMessageId: asNonEmptyString(payload?.id),
    }
  } catch (error) {
    return {
      attempted: true,
      delivered: false,
      error: error instanceof Error ? error.message : "sendly_sms_send_failed",
    }
  }
}

async function sendDepositConfirmationSmsViaTwilio(params: {
  /** Locked with a card on file, nothing charged (D-1006-04): the copy says so. */
  cardOnFile?: boolean
  depositAmount?: number
  recipientPhone: string
  bookingId: string
  selfServiceLink: string
  timeUnknown?: boolean
}): Promise<NotificationDeliveryResult> {
  const accountSid = asNonEmptyString(process.env.TWILIO_ACCOUNT_SID)
  const authToken = asNonEmptyString(process.env.TWILIO_AUTH_TOKEN)
  // Prefer the Messaging Service: the approved A2P 10DLC campaign is attached
  // to it, and sending through it is what keeps carriers from rejecting the
  // message with error 30034. TWILIO_FROM_NUMBER stays as a fallback.
  const messagingServiceSid = asNonEmptyString(process.env.TWILIO_MESSAGING_SERVICE_SID)
  const fromNumber = asNonEmptyString(process.env.TWILIO_FROM_NUMBER)

  if (!accountSid || !authToken || (!messagingServiceSid && !fromNumber)) {
    return {
      attempted: false,
      delivered: false,
      skippedReason: "twilio_not_configured",
    }
  }

  const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`
  const auth = Buffer.from(`${accountSid}:${authToken}`).toString("base64")
  const body = new URLSearchParams({
    To: params.recipientPhone,
    Body: depositConfirmationSmsText({ ...params, replyLine: true }),
  })
  if (messagingServiceSid) {
    body.set("MessagingServiceSid", messagingServiceSid)
  } else if (fromNumber) {
    body.set("From", fromNumber)
  }

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
      cache: "no-store",
    })

    const payload = (await response.json().catch(() => null)) as { sid?: unknown; message?: unknown } | null
    if (!response.ok) {
      return {
        attempted: true,
        delivered: false,
        error: asNonEmptyString(payload?.message) ?? `twilio_http_${response.status}`,
      }
    }

    return {
      attempted: true,
      delivered: true,
      providerMessageId: asNonEmptyString(payload?.sid),
    }
  } catch (error) {
    return {
      attempted: true,
      delivered: false,
      error: error instanceof Error ? error.message : "sms_send_failed",
    }
  }
}

function isLikelyUuid(value: string | undefined): value is string {
  if (!value) return false
  return UUID_PATTERN.test(value)
}

function getStripeObjectId(event: Stripe.Event): string | null {
  const object = event.data?.object as { id?: unknown } | undefined
  return typeof object?.id === "string" ? object.id : null
}

function normalizePaymentIntentId(
  value: Stripe.Checkout.Session["payment_intent"] | Stripe.Charge["payment_intent"],
): string | undefined {
  if (typeof value === "string" && value.trim()) {
    return value
  }
  if (value && typeof value === "object" && "id" in value) {
    const candidate = (value as { id?: unknown }).id
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate
    }
  }
  return undefined
}

function amountFromMinorUnits(amountMinor: number | null | undefined): number | undefined {
  if (typeof amountMinor !== "number" || !Number.isFinite(amountMinor)) {
    return undefined
  }
  return Number((amountMinor / 100).toFixed(2))
}


/**
 * A setup-mode Checkout session (D-1006-04: card on file, nothing charged)
 * carries a SetupIntent instead of a PaymentIntent. Read the saved card so the
 * booking and the CRM order can charge it on the day. Never throws.
 */
async function readCardOnFile(session: Stripe.Checkout.Session): Promise<CrmCardOnFile | null> {
  if (session.mode !== "setup" && session.metadata?.card_on_file !== "1") return null
  const setupIntentId = typeof session.setup_intent === "string" ? session.setup_intent : session.setup_intent?.id
  const customerFromSession = typeof session.customer === "string" ? session.customer : session.customer?.id ?? undefined
  const base: CrmCardOnFile = { setupIntentId: setupIntentId ?? undefined, customerId: customerFromSession }
  if (!setupIntentId) return base
  try {
    const intent = await getStripeServerClient().setupIntents.retrieve(setupIntentId, { expand: ["payment_method"] })
    const pm = intent.payment_method && typeof intent.payment_method === "object" ? intent.payment_method : null
    const funding = pm?.card?.funding
    return {
      ...base,
      customerId: base.customerId ?? (typeof intent.customer === "string" ? intent.customer : intent.customer?.id ?? undefined),
      paymentMethodId: pm?.id ?? (typeof intent.payment_method === "string" ? intent.payment_method : undefined),
      brand: pm?.card?.brand ?? undefined,
      last4: pm?.card?.last4 ?? undefined,
      funding: funding === "credit" || funding === "debit" || funding === "prepaid" ? funding : "unknown",
    }
  } catch (error) {
    console.error("[stripe/webhook] Failed to read the saved card for a setup session:", { sessionId: session.id, error })
    return base
  }
}

/**
 * The card saved with the lock deposit (payment mode with setup_future_usage off_session, owner
 * 2026-12-01), read off the PaymentIntent so the booking and the CRM order keep it where a card on file is
 * kept: the late-cancel fee and the bill after the party are charged to it later. Never throws.
 */
async function readDepositCard(session: Stripe.Checkout.Session, paymentIntentId: string | undefined): Promise<CrmCardOnFile | null> {
  if (session.mode !== "payment") return null
  const customerFromSession = typeof session.customer === "string" ? session.customer : session.customer?.id ?? undefined
  const bare = customerFromSession ? { customerId: customerFromSession } : null
  if (!paymentIntentId) return bare
  try {
    const intent = await getStripeServerClient().paymentIntents.retrieve(paymentIntentId, { expand: ["payment_method"] })
    return savedCardFromPaymentIntent(intent, customerFromSession)
  } catch (error) {
    console.error("[stripe/webhook] Failed to read the card saved with the deposit:", { sessionId: session.id, paymentIntentId, error })
    return bare
  }
}

function readAttributionFromStripeMetadata(metadata: Stripe.Metadata | null | undefined): AttributionFields {
  if (!metadata) return {}
  const result: AttributionFields = {}
  for (const key of ATTRIBUTION_KEYS) {
    const normalized = asNonEmptyString(metadata[key])
    if (normalized) {
      result[key] = normalized
    }
  }
  return result
}

async function loadBookingCrmSnapshot(
  supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>,
  bookingId: string | null,
): Promise<CrmBookingSnapshot | null> {
  if (!bookingId) {
    return null
  }

  const { data, error } = await supabase
    .from("bookings")
    .select(
      "id, full_name, phone, email, event_date, event_time, address, guest_adults, guest_kids, total_cost, travel_fee, special_requests, deposit_amount",
    )
    .eq("id", bookingId)
    .maybeSingle()

  if (error) {
    console.error("[stripe/webhook] Failed to load booking snapshot for CRM sync:", error)
    return null
  }

  if (!data) {
    return null
  }

  return data as CrmBookingSnapshot
}

async function registerEventForIdempotency(
  supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>,
  event: Stripe.Event,
): Promise<"accepted" | "duplicate" | "error"> {
  const { error } = await supabase.from("stripe_webhook_events").insert({
    event_id: event.id,
    event_type: event.type,
    stripe_object_id: getStripeObjectId(event),
    livemode: event.livemode,
    received_at: new Date().toISOString(),
  })

  if (!error) {
    return "accepted"
  }

  if ((error as { code?: string }).code === "23505") {
    return "duplicate"
  }

  console.error("[stripe/webhook] Failed to register event idempotency key:", error)
  return "error"
}

/**
 * The lead's newest texted quote (landing_quote_text): the travel it quoted,
 * whether it left travel pending, and the town it was for.
 */
async function latestTextedQuote(
  supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>,
  leadId: string | undefined,
): Promise<{ travelFee: number | null; travelPending: boolean; city: string | null } | null> {
  if (!leadId || !isLikelyUuid(leadId)) return null
  const { data } = await supabase
    .from("lead_touchpoints")
    .select("raw_payload_json")
    .eq("lead_id", leadId)
    .eq("touchpoint_type", "landing_quote_text")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle()
  const payload = (data?.raw_payload_json ?? null) as Record<string, unknown> | null
  if (!payload) return null
  const computed = (payload.computed ?? {}) as Record<string, unknown>
  const travelFee = Number(computed.travelFee)
  return {
    travelFee: Number.isFinite(travelFee) ? travelFee : null,
    travelPending: payload.travelPending === true,
    city: asNonEmptyString(payload.cityName) ?? null,
  }
}

/**
 * Travel and the order's address, settled as the lock completes
 * (lib/lock-travel.ts, 2026-10-21). Until then every self-locked order came
 * in at $0 travel - the placeholder booking's - and sometimes with an address
 * the day map could not place ("210 Georgina Avenue"). Started as soon as the
 * webhook arrives, alongside the booking update; never throws.
 */
async function lockTravelForSession(
  supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>,
  session: Stripe.Checkout.Session,
): Promise<LockTravel | null> {
  try {
    const metadata = session.metadata ?? {}
    let typed = asNonEmptyString(metadata.location)
    if (!typed) {
      // A booking from the old booking form carries its own address.
      const { data } = await supabase.from("bookings").select("address").eq("stripe_session_id", session.id).maybeSingle()
      typed = asNonEmptyString((data as { address?: unknown } | null)?.address)
    }
    const deal = decodeDeal(metadata.custom_deal)
    const texted = await latestTextedQuote(supabase, asNonEmptyString(metadata.lead_id)).catch(() => null)
    // The town the customer was quoted for: the link's place when they typed
    // a street over it, else the texted quote's.
    const place = asNonEmptyString(metadata.location_hint) ?? texted?.city ?? null
    // A deal or an agreed total reshapes the link's estimate, so its travel
    // part cannot be read off it.
    const plainEstimate = !deal && !(Number(metadata.agreed_total) > 0)
    const quotedFee = quotedTravel({
      textedQuote: texted,
      estimate: plainEstimate
        ? {
            amount: Number(metadata.estimate_high),
            adults: Number(metadata.adults) || 0,
            kids: Number(metadata.kids) || 0,
            eventDate: asNonEmptyString(metadata.event_date) ?? null,
          }
        : null,
      place: place ?? typed ?? null,
    })
    return await resolveLockTravel({ address: typed, cityHint: place, quotedFee, waived: deal?.travelWaived === true })
  } catch (error) {
    console.error("[stripe/webhook] Lock travel could not be settled:", { sessionId: session.id, error })
    return null
  }
}

/**
 * What this lead's quote had, by when it came in: before the 10-14 tier closed
 * it had that tier (D-1102-01), before the party-size ladder closed it had the
 * ladder (D-1105-01), so it locks at that price. A failed read costs a hand fix
 * on the invoice, never the lock.
 */
async function leadQuotedTiers(
  supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>,
  session: Stripe.Checkout.Session,
): Promise<{ closedTier: boolean; ladder: boolean }> {
  const none = { closedTier: false, ladder: false }
  const leadId = asNonEmptyString(session.metadata?.lead_id)
  if (!leadId) return none
  try {
    const { data, error } = await supabase.from("leads").select("created_at").eq("id", leadId).maybeSingle()
    if (error) throw error
    const createdAt = (data as { created_at?: string | null } | null)?.created_at
    return { closedTier: quotedBeforeTierClosed(createdAt), ladder: quotedBeforeLadderClosed(createdAt) }
  } catch (error) {
    console.error("[stripe/webhook] Could not read the lead's quote date:", { leadId, error })
    return none
  }
}

/** The settled address, ZIP and travel fee onto the booking row the CRM snapshot is read from. */
async function persistLockTravel(
  supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>,
  bookingId: string,
  travel: LockTravel,
) {
  const patch: Record<string, unknown> = {}
  if (travel.standardized && travel.address) patch.address = travel.address
  if (travel.zip) patch.zip_code = travel.zip
  if (travel.fee !== null) patch.travel_fee = travel.fee
  if (Object.keys(patch).length === 0) return
  const { error } = await supabase.from("bookings").update(patch).eq("id", bookingId)
  if (error) console.error("[stripe/webhook] Failed to save lock travel on the booking:", { bookingId, error })
}

async function handleCheckoutSessionCompleted(
  supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>,
  session: Stripe.Checkout.Session,
) {
  // Map lookups take a few seconds; they run while the booking is updated.
  const lockTravelPromise = lockTravelForSession(supabase, session)
  const paymentIntentId = normalizePaymentIntentId(session.payment_intent)
  const cardOnFile = await readCardOnFile(session)
  // The deposit lock (from 2026-12-02) is paid and saves the same card for later charges.
  const depositCard = cardOnFile ? null : await readDepositCard(session, paymentIntentId)
  const depositAmount = cardOnFile ? 0 : amountFromMinorUnits(session.amount_total)
  const bookingIdFromMetadata = session.metadata?.booking_id
  const attribution = readAttributionFromStripeMetadata(session.metadata)
  const bookingSyncWarnings: string[] = []

  // Paid deposit or card on file, the card lands in the same booking columns (lib/lock-deposit.ts).
  const bookingUpdate = lockBookingUpdate({
    sessionId: session.id,
    paymentIntentId,
    depositAmount,
    cardOnFile,
    depositCard,
    nowIso: new Date().toISOString(),
  })
  if (attribution.utm_source) bookingUpdate.utm_source = attribution.utm_source
  if (attribution.utm_medium) bookingUpdate.utm_medium = attribution.utm_medium
  if (attribution.utm_campaign) bookingUpdate.utm_campaign = attribution.utm_campaign
  if (attribution.utm_term) bookingUpdate.utm_term = attribution.utm_term
  if (attribution.utm_content) bookingUpdate.utm_content = attribution.utm_content
  if (attribution.gclid) bookingUpdate.gclid = attribution.gclid
  if (attribution.wbraid) bookingUpdate.wbraid = attribution.wbraid
  if (attribution.gbraid) bookingUpdate.gbraid = attribution.gbraid
  if (attribution.oppref) bookingUpdate.oppref = attribution.oppref

  let updatedBookingId: string | null = null

  const { data: bySessionData, error: bySessionError } = await supabase
    .from("bookings")
    .update(bookingUpdate)
    .eq("stripe_session_id", session.id)
    .select("id")
    .maybeSingle()

  if (bySessionError) {
    console.error("[stripe/webhook] Failed to update booking by stripe_session_id:", bySessionError)
    bookingSyncWarnings.push(`stripe_session_id:${bySessionError.message}`)
  }

  if (bySessionData?.id) {
    updatedBookingId = bySessionData.id
  }

  if (!updatedBookingId && isLikelyUuid(bookingIdFromMetadata)) {
    const { data: byIdData, error: byIdError } = await supabase
      .from("bookings")
      .update(bookingUpdate)
      .eq("id", bookingIdFromMetadata)
      .select("id")
      .maybeSingle()

    if (byIdError) {
      console.error("[stripe/webhook] Failed to update booking by metadata booking_id:", byIdError)
      bookingSyncWarnings.push(`booking_id:${byIdError.message}`)
    }

    if (byIdData?.id) {
      updatedBookingId = byIdData.id
    }
  }

  if (bookingSyncWarnings.length > 0) {
    console.warn("[stripe/webhook] Continuing without confirmed marketing booking sync.", {
      sessionId: session.id,
      bookingIdFromMetadata,
      warnings: bookingSyncWarnings,
    })
  }

  if (!updatedBookingId) {
    console.warn("[stripe/webhook] checkout.session.completed did not match any booking.", {
      sessionId: session.id,
      bookingIdFromMetadata,
    })
  }

  // Backfill placeholder identity from the checkout session BEFORE the CRM
  // snapshot is taken, so the order, receipts, and planner lookups all carry
  // the payer's real contact info (2026-09-05: a quote-flow deposit shipped
  // an order as "Guest"/unknown@example.com and every notification fell flat).
  if (updatedBookingId) {
    const realEmail = asRealEmail(session.customer_details?.email) ?? asRealEmail(session.customer_email)
    const realName = asRealName(session.customer_details?.name)
    let realPhone = asRealPhone(session.customer_details?.phone)
    // Lock sessions collect no phone at Stripe (the card-on-file setup mode,
    // D-1006-04, could not; the deposit lock does not ask) and the placeholder
    // booking says "TBD", so the lead the link came from is
    // the only place the number lives. Without it the booking, the CRM order,
    // the ops email and - worst - the customer's confirmation text with the
    // planner link were all phone-less on every card-on-file lock
    // (RH-20261007-9885, 2026-10-06: "Customer Phone: N/A", SMS skipped).
    if (!realPhone) {
      const leadId = asNonEmptyString(session.metadata?.lead_id)
      if (leadId) {
        const { data: lead } = await supabase.from("leads").select("phone").eq("id", leadId).maybeSingle()
        realPhone = asRealPhone(lead?.phone)
      }
    }
    if (realEmail || realName || realPhone) {
      const { data: current } = await supabase
        .from("bookings")
        .select("full_name,email,phone")
        .eq("id", updatedBookingId)
        .maybeSingle()
      const backfill: Record<string, unknown> = {}
      if (realEmail && !asRealEmail(current?.email)) backfill.email = realEmail
      if (realName && !asRealName(current?.full_name)) backfill.full_name = realName
      if (realPhone && !asRealPhone(current?.phone)) backfill.phone = realPhone
      if (Object.keys(backfill).length > 0) {
        const { error: backfillError } = await supabase.from("bookings").update(backfill).eq("id", updatedBookingId)
        if (backfillError) {
          console.error("[stripe/webhook] Failed to backfill booking identity from checkout session:", backfillError)
        }
      }
    }
  }

  const lockTravel = await lockTravelPromise
  if (lockTravel && updatedBookingId) await persistLockTravel(supabase, updatedBookingId, lockTravel)

  const bookingSnapshot = await loadBookingCrmSnapshot(supabase, updatedBookingId)

  return {
    ok: true as const,
    updatedBookingId,
    paymentIntentId,
    depositAmount,
    cardOnFile,
    depositCard,
    bookingSnapshot,
    bookingSyncWarnings,
    lockTravel,
  }
}

/**
 * 把一笔退款落到订单账上。
 *
 * 2026-09-23 之前这件事根本没做：handleChargeRefunded 只更新 bookings（老的
 * 押金流程），而尾款住在 orders/payments 里。结果是退了 $1,315.91 给客户，
 * 账面还写着"已收"，订单实收虚高了整整一笔。
 *
 * 口径：payments 是流水账本，orders 上那几个合计列都从它重算——
 *   实收 = Σ(金额 − 已退)，押金和尾款分开记
 *   应收 = max(0, 报价 − 实收)
 * 所以同一笔 webhook 重放多少次，算出来都一样（幂等）。
 */
async function applyRefundToOrder(
  supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>,
  paymentIntentId: string,
  charge: Stripe.Charge,
): Promise<{ applied: boolean; reason?: string; orderId?: string }> {
  const refundedCents = typeof charge.amount_refunded === "number" ? charge.amount_refunded : 0
  if (refundedCents <= 0) return { applied: false, reason: "no_refund_amount" }

  const { data: payment } = await supabase
    .from("payments")
    .select("id, order_id, amount_cents")
    .eq("external_payment_id", paymentIntentId)
    .maybeSingle()
  if (!payment?.order_id) return { applied: false, reason: "no_payment_row" }

  const paidCents = typeof payment.amount_cents === "number" ? payment.amount_cents : 0
  const refunded = Math.min(refundedCents, paidCents)
  await supabase
    .from("payments")
    .update({
      refunded_amount_cents: refunded,
      // status 只有 paid/failed/refunded 三个值，所以退一部分时保持 paid，
      // 真实金额看 refunded_amount_cents。
      status: refunded >= paidCents ? "refunded" : "paid",
      refunded_at: new Date().toISOString(),
    })
    .eq("id", payment.id)

  const { data: rows } = await supabase
    .from("payments")
    .select("type, status, amount_cents, refunded_amount_cents")
    .eq("order_id", payment.order_id)

  const { data: order } = await supabase
    .from("orders")
    .select("quoted_total_cents")
    .eq("id", payment.order_id)
    .maybeSingle()
  const quoted = typeof order?.quoted_total_cents === "number" ? order.quoted_total_cents : null
  const ledger = ledgerProjection((rows ?? []) as LedgerRow[], quoted)

  await supabase
    .from("orders")
    .update({
      deposit_paid_total_cents: ledger.depositCents,
      non_deposit_paid_total_cents: ledger.nonDepositCents,
      amount_paid_total_cents: ledger.paidCents,
      refund_total_cents: ledger.refundCents,
      ...(ledger.balanceDueCents !== null ? { balance_due_cents: ledger.balanceDueCents } : {}),
      // 押金退光了就不再是"已验押金"的单。
      ...(ledger.depositCents <= 0 ? { deposit_status: "refunded" } : {}),
    })
    .eq("id", payment.order_id)

  return { applied: true, orderId: payment.order_id }
}

async function handleChargeRefunded(
  supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>,
  charge: Stripe.Charge,
) {
  const paymentIntentId = normalizePaymentIntentId(charge.payment_intent)
  const refundedAmount = amountFromMinorUnits(charge.amount_refunded || charge.amount)

  if (!paymentIntentId) {
    return {
      ok: true as const,
      updated: false,
      updatedBookingId: null,
      paymentIntentId: undefined,
      refundedAmount,
      bookingSnapshot: null,
      reason: "missing_payment_intent",
    }
  }

  // 尾款退款住在 orders/payments，下面那套 bookings 更新管不到它。
  const orderRefund = await applyRefundToOrder(supabase, paymentIntentId, charge)
  if (orderRefund.applied && orderRefund.orderId) {
    await supabase.from("order_events").insert({
      order_id: orderRefund.orderId,
      actor: "system:stripe_webhook",
      action: "refund_recorded",
      metadata: {
        payment_intent: paymentIntentId,
        refunded_cents: charge.amount_refunded ?? 0,
        charge_id: charge.id,
      },
    })
  }

  const bookingUpdate: Record<string, unknown> = {
    deposit_status: "refunded",
    status: "pending",
    deposit: 0,
    updated_at: new Date().toISOString(),
  }

  if (typeof refundedAmount === "number") {
    bookingUpdate.deposit_amount = refundedAmount
  }

  const { data, error } = await supabase
    .from("bookings")
    .update(bookingUpdate)
    .eq("payment_intent_id", paymentIntentId)
    .select("id")
    .maybeSingle()

  if (error) {
    console.error("[stripe/webhook] Failed to mark booking refunded by payment_intent_id:", error)
    return { ok: false as const, error: "Failed to update refunded booking state." }
  }

  const updatedBookingId = data?.id ?? null
  if (!updatedBookingId) {
    console.warn("[stripe/webhook] charge.refunded did not match any booking by payment_intent_id.", {
      chargeId: charge.id,
      paymentIntentId,
    })
  }

  const bookingSnapshot = await loadBookingCrmSnapshot(supabase, updatedBookingId)

  return {
    ok: true as const,
    updated: Boolean(updatedBookingId),
    updatedBookingId,
    paymentIntentId,
    refundedAmount,
    bookingSnapshot,
  }
}

async function sendCustomerDepositNotifications(params: {
  session: Stripe.Checkout.Session
  updatedBookingId: string | null
  bookingSnapshot: CrmBookingSnapshot | null
  crmAssignedOrderNo?: string | null
  /** Dollars paid at the lock: the $9.90 deposit, or 0 for a card on file. */
  depositAmount?: number
}): Promise<{
  bookingId?: string
  selfServiceLinkReady: boolean
  selfServiceLink?: string
  email: NotificationDeliveryResult
  sms: NotificationDeliveryResult
}> {
  const bookingId = resolvePreferredBookingNumber({
    crmAssignedOrderNo: params.crmAssignedOrderNo,
    updatedBookingId: params.updatedBookingId,
    bookingSnapshotId: params.bookingSnapshot?.id,
    sessionBookingId: params.session.metadata?.booking_id,
    clientReferenceId: params.session.client_reference_id,
    specialRequests: params.bookingSnapshot?.special_requests ?? null,
  })
  const customerEmail =
    asRealEmail(params.bookingSnapshot?.email) ??
    asRealEmail(params.session.customer_details?.email) ??
    asRealEmail(params.session.customer_email) ??
    asRealEmail(params.session.metadata?.customer_email)
  const customerPhone =
    asContactPhone(asRealPhone(params.bookingSnapshot?.phone)) ??
    asContactPhone(params.session.customer_details?.phone) ??
    asContactPhone(params.session.metadata?.customer_phone)
  const selfServiceLink = await buildOrderKeyLink({
    baseUrl:
      asNonEmptyString(process.env.INVOICE_SELF_SERVICE_BASE_URL) ??
      asNonEmptyString(process.env.NEXT_PUBLIC_INVOICE_SELF_SERVICE_BASE_URL),
    bookingId,
    email: customerEmail,
    phone: customerPhone,
  })

  const [email, sms] = shouldSuppressExternalNotifications()
    ? [
        buildSuppressedNotificationResult("preview_mode_suppressed"),
        buildSuppressedNotificationResult("preview_mode_suppressed"),
      ]
    : await Promise.all([
        sendDepositConfirmationEmail({
          cardOnFile: params.session.mode === "setup",
          depositAmount: params.depositAmount,
          recipientEmail: customerEmail,
          bookingId,
          selfServiceLink,
        }),
        sendDepositConfirmationSms({
          cardOnFile: params.session.mode === "setup",
          depositAmount: params.depositAmount,
          recipientPhone: customerPhone,
          bookingId,
          selfServiceLink,
          timeUnknown: isTimeUnknown(params.bookingSnapshot?.event_time ?? params.session.metadata?.event_time),
        }),
      ])

  return {
    bookingId,
    selfServiceLinkReady: Boolean(selfServiceLink),
    selfServiceLink,
    email,
    sms,
  }
}

async function sendOpsDepositPaidNotification(params: {
  session: Stripe.Checkout.Session
  bookingSnapshot: CrmBookingSnapshot | null
  updatedBookingId: string | null
  crmAssignedOrderNo?: string | null
  paymentIntentId?: string
  depositAmount?: number
  /** The card kept for the late-cancel fee and the bill (card on file, or the card that paid the deposit). */
  savedCard?: CrmCardOnFile | null
  customerNotification: {
    bookingId?: string
    selfServiceLink?: string
  }
  /** How the order's travel was settled at lock (lib/lock-travel.ts); null when that step itself failed. */
  lockTravel?: LockTravel | null
}): Promise<OpsEmailDeliveryResult> {
  const bookingId = params.customerNotification.bookingId
  const customerName =
    asRealName(params.bookingSnapshot?.full_name) ??
    asRealName(params.session.customer_details?.name) ??
    asRealName(params.session.metadata?.customer_name) ??
    "N/A"
  const customerEmail =
    asRealEmail(params.bookingSnapshot?.email) ??
    asRealEmail(params.session.customer_details?.email) ??
    asRealEmail(params.session.customer_email) ??
    asRealEmail(params.session.metadata?.customer_email) ??
    "N/A"
  const customerPhone =
    asRealPhone(params.bookingSnapshot?.phone) ??
    asNonEmptyString(params.session.customer_details?.phone) ??
    asNonEmptyString(params.session.metadata?.customer_phone) ??
    "N/A"
  const eventDate =
    asNonEmptyString(params.bookingSnapshot?.event_date) ?? asNonEmptyString(params.session.metadata?.event_date) ?? "N/A"
  const eventTime =
    asNonEmptyString(params.bookingSnapshot?.event_time) ?? asNonEmptyString(params.session.metadata?.event_time) ?? "N/A"
  const eventAddress =
    asNonEmptyString(params.bookingSnapshot?.address) ?? asNonEmptyString(params.session.metadata?.location) ?? "N/A"
  const guestAdults = params.bookingSnapshot?.guest_adults ?? params.session.metadata?.adults ?? "N/A"
  const guestKids = params.bookingSnapshot?.guest_kids ?? params.session.metadata?.kids ?? "N/A"
  const depositAmountText =
    typeof params.depositAmount === "number" && Number.isFinite(params.depositAmount)
      ? `$${params.depositAmount.toFixed(2)}`
      : "N/A"
  const source =
    asNonEmptyString(params.session.metadata?.deposit_source) ??
    asNonEmptyString(params.session.metadata?.source) ??
    "stripe_webhook"
  const selfServiceLink = asNonEmptyString(params.customerNotification.selfServiceLink) ?? "N/A"
  // Travel on the order, and how it was reached. Unknown travel is never a
  // quiet $0: it says so here and in the subject, so someone checks the address.
  const travel = params.lockTravel
  const travelUnknown = !travel || (travel.fee === null && !travel.waived)
  const travelText = travel ? travel.summary : "NOT SETTLED - lock travel step failed: check the address and run desk travel"
  const travelMark = travelUnknown ? "⚠ " : travel?.source === "quote" ? "(not measured) " : ""
  // A wallet here means Apple Pay / Google Pay were still offered (STRIPE_DEPOSIT_PMC_ID unset).
  const savedCardText = describeSavedCard(params.savedCard) || "N/A"

  const lines = [
    "Deposit payment completed for Real Hibachi.",
    `Booking Number: ${bookingId ?? "N/A"}`,
    `Stripe Session ID: ${params.session.id}`,
    `Payment Intent ID: ${params.paymentIntentId ?? "N/A"}`,
    `Source: ${source}`,
    `Customer Name: ${customerName}`,
    `Customer Email: ${customerEmail}`,
    `Customer Phone: ${customerPhone}`,
    `Event Date: ${eventDate}`,
    `Event Time: ${eventTime}`,
    `Location: ${eventAddress}`,
    `Travel: ${travelMark}${travelText}`,
    `Guests: adults=${guestAdults}, kids=${guestKids}`,
    `Deposit Amount: ${depositAmountText}`,
    `Saved Card: ${savedCardText}`,
    `Self-Service Link: ${selfServiceLink}`,
  ]

  const html = [
    "<p>Deposit payment completed for Real Hibachi.</p>",
    `<p><strong>Booking Number:</strong> ${bookingId ?? "N/A"}</p>`,
    `<p><strong>Stripe Session ID:</strong> ${params.session.id}</p>`,
    `<p><strong>Payment Intent ID:</strong> ${params.paymentIntentId ?? "N/A"}</p>`,
    `<p><strong>Source:</strong> ${source}</p>`,
    `<p><strong>Customer Name:</strong> ${customerName}</p>`,
    `<p><strong>Customer Email:</strong> ${customerEmail}</p>`,
    `<p><strong>Customer Phone:</strong> ${customerPhone}</p>`,
    `<p><strong>Event Date:</strong> ${eventDate}</p>`,
    `<p><strong>Event Time:</strong> ${eventTime}</p>`,
    `<p><strong>Location:</strong> ${eventAddress}</p>`,
    `<p><strong>Travel:</strong> ${escapeHtml(`${travelMark}${travelText}`)}</p>`,
    `<p><strong>Guests:</strong> adults=${guestAdults}, kids=${guestKids}</p>`,
    `<p><strong>Deposit Amount:</strong> ${depositAmountText}</p>`,
    `<p><strong>Saved Card:</strong> ${escapeHtml(savedCardText)}</p>`,
    selfServiceLink === "N/A"
      ? "<p><strong>Self-Service Link:</strong> N/A</p>"
      : `<p><strong>Self-Service Link:</strong> <a href="${selfServiceLink}">${selfServiceLink}</a></p>`,
  ].join("")

  return sendSupportNotificationEmail({
    subject: `${travelUnknown ? "⚠ Travel unknown · " : ""}Deposit Paid: ${bookingId ?? params.session.id}`,
    text: lines.join("\n"),
    html,
    replyTo: customerEmail !== "N/A" ? customerEmail : undefined,
  })
}

// A texted balance pay-link came back paid. Unlike a deposit this creates no
// order — it settles the one the link was minted against, so the whole job is
// to find that order and push a payment.received/final event onto it. When the
// link carries no order (a contact with no single open balance), the money is
// real but unattributable: that raises an ops email so somebody books it by
// hand, which is strictly better than the silent drop this replaces.
async function handleBalancePaymentCompleted(
  supabase: NonNullable<ReturnType<typeof createServerSupabaseClient>>,
  event: Stripe.Event,
  session: Stripe.Checkout.Session,
): Promise<{ status: string; detail?: string }> {
  const amountCents = typeof session.amount_total === "number" ? session.amount_total : 0
  const paymentIntentId = asNonEmptyString(
    typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id,
  )
  const externalPaymentId = paymentIntentId ?? session.id
  const orderId = asNonEmptyString(session.metadata?.order_id)
  const customerName = asNonEmptyString(session.metadata?.customer_name)

  const alertUnattributed = async (reason: string) => {
    console.error("[stripe/webhook] Balance payment could not be attributed to an order.", {
      eventId: event.id,
      sessionId: session.id,
      paymentIntentId,
      amountCents,
      reason,
      orderMatch: session.metadata?.order_match,
    })
    await sendSupportNotificationEmail({
      subject: `⚠️ Unattributed balance payment $${(amountCents / 100).toFixed(2)}`,
      text: [
        "A balance pay-link was paid but could not be booked against an order automatically.",
        "Record it by hand in the orders workbench (登记尾款收款), then reconcile in Stripe.",
        `Amount: $${(amountCents / 100).toFixed(2)}`,
        `Customer: ${customerName ?? session.customer_details?.name ?? "unknown"}`,
        `Email: ${session.customer_details?.email ?? "unknown"}`,
        `Note: ${session.metadata?.note ?? "—"}`,
        `Stripe Session: ${session.id}`,
        `Payment Intent: ${paymentIntentId ?? "N/A"}`,
        `Reason: ${reason}`,
      ].join("\n"),
    })
    return { status: "unattributed", detail: reason }
  }

  if (!amountCents) return alertUnattributed("missing_amount")
  if (!orderId) return alertUnattributed(session.metadata?.order_match ?? "no_order_on_link")

  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select("id, order_no, source_ref, customer_name, customer_email, customer_phone, event_start, event_address")
    .eq("id", orderId)
    .maybeSingle()
  if (orderError) return alertUnattributed(`order_lookup_failed:${orderError.message}`)
  if (!order) return alertUnattributed(`order_not_found:${orderId}`)
  if (!order.source_ref) return alertUnattributed(`order_has_no_source_ref:${order.order_no ?? orderId}`)

  // Owner 2026-12-12 「以后只要卡付 就得能够再次扣款」: the card this checkout saved goes on the order,
  // in the columns the lock deposit's card uses (lib/saved-card-checkout.ts), so a later charge knows
  // which card. Never throws: the payment is booked whatever happens here.
  const savedCard = await saveBalanceCardToOrder({
    stripe: getStripeServerClient(),
    supabase,
    orderId: order.id,
    paymentIntentId,
    sessionCustomer: session.customer,
  })
  if (!savedCard.saved && savedCard.reason !== "card_not_saved") {
    console.warn("[stripe/webhook] The card saved with a balance payment was not written to the order.", {
      orderNo: order.order_no,
      reason: savedCard.reason,
    })
  }

  // Staff have been entering these Stripe payments by hand ever since the
  // webhook dropped them, and that habit will outlive this fix. Any settled
  // balance row on this order for the same amount is almost certainly this
  // very payment, so flag it instead of booking the money twice — two
  // identical balance payments on one order is the rarer story, and the
  // timeline entry puts it in front of whoever reconciles.
  const { data: priorFinal } = await supabase
    .from("payments")
    .select("id, external_payment_id, provider, amount_cents")
    .eq("order_id", order.id)
    .eq("type", "final")
    .eq("status", "paid")
    .eq("amount_cents", amountCents)
    .neq("external_payment_id", externalPaymentId)
    .limit(1)

  if (priorFinal && priorFinal.length > 0) {
    console.warn("[stripe/webhook] Balance already settled for this amount; skipping possible duplicate.", {
      eventId: event.id,
      orderNo: order.order_no,
      amountCents,
      existingPaymentId: priorFinal[0].external_payment_id,
    })
    await supabase.from("order_events").insert({
      order_id: order.id,
      actor: "system:stripe_webhook",
      action: "final_payment_duplicate_skipped",
      metadata: {
        amount_cents: amountCents,
        stripe_payment_intent: paymentIntentId ?? null,
        checkout_session_id: session.id,
        matched_existing_payment_id: priorFinal[0].external_payment_id,
        matched_existing_provider: priorFinal[0].provider,
      },
    })
    await sendSupportNotificationEmail({
      subject: `⚠️ Possible duplicate balance payment on ${order.order_no ?? order.id}`,
      text: [
        "A Stripe balance payment matched an amount already settled on this order, so it was NOT booked again.",
        "Check Stripe: if the customer really paid twice, one of them needs refunding.",
        `Order: ${order.order_no ?? order.id}`,
        `Amount: $${(amountCents / 100).toFixed(2)}`,
        `Existing payment: ${priorFinal[0].external_payment_id} (${priorFinal[0].provider})`,
        `New Stripe payment: ${externalPaymentId}`,
      ].join("\n"),
    })
    return { status: "duplicate_of_existing_payment" }
  }

  const built = buildBalancePaidEventEnvelope({
    eventId: `evt_stripe_balance_${event.id}`,
    order: { ...order, source_ref: String(order.source_ref) },
    amountCents,
    externalPaymentId,
    provider: "stripe",
    paidAt: new Date(typeof session.created === "number" ? session.created * 1000 : Date.now()).toISOString(),
    transactionRef: externalPaymentId,
    metadata: {
      payment_kind: "final_balance",
      entry_surface: "stripe_webhook",
      stripe_event_id: event.id,
      checkout_session_id: session.id,
      livemode: session.livemode,
      deployment_environment: getRuntimeEnvironmentTag(),
      stripe_mode: session.livemode ? "live" : "test",
      notification_mode: shouldSuppressExternalNotifications() ? "suppressed" : "live",
    },
  })
  if (!built.ok) return alertUnattributed(built.detail)

  // Same durable path the deposit takes: enqueue first, then try to deliver.
  // If the CRM is down the outbox replays it, so the webhook never has to ask
  // Stripe to retry and the payment can't be lost between the two systems.
  const enqueued = await enqueueCrmOutboxEvent(supabase, {
    eventId: built.envelope.event_id,
    eventType: built.envelope.event_type,
    payload: built.envelope,
  })
  if (!enqueued.ok) {
    if (enqueued.conflict) return { status: "already_enqueued" }
    console.error("[stripe/webhook] Failed to enqueue balance payment:", {
      eventId: event.id,
      orderNo: order.order_no,
      error: enqueued.error,
    })
    await alertUnattributed(`outbox_enqueue_failed:${enqueued.error}`)
    return { status: "enqueue_failed", detail: enqueued.error }
  }

  const delivered = await deliverCrmOutboxRecord(supabase, enqueued.record)

  await supabase.from("order_events").insert({
    order_id: order.id,
    actor: "system:stripe_webhook",
    action: "final_payment_confirmed",
    metadata: {
      channel: "stripe_link",
      amount_cents: amountCents,
      external_payment_id: externalPaymentId,
      checkout_session_id: session.id,
      crm_delivered: delivered.ok ? delivered.delivered : false,
      // The chef's share of this one payment, as /pay split it (null: a workbench pay link,
      // which carries no tip). The order's gratuity is the sum over its payments (lib/paid-gratuity.ts).
      chef_gratuity_cents: tipFromMetadata(session.metadata ?? null),
    },
  })

  // A balance paid in two goes (Ethlyn RH-20261023-1733, 2026-11-28: $2,600 then $265) kept
  // only the last payment's tip on the order. Re-add every paid payment's tip now that this
  // one has landed. Never fails the webhook: the money is already booked above.
  try {
    await recomputePaidGratuity(supabase, order.id, stripeSessionTipFetcher(getStripeServerClient()))
  } catch (err) {
    console.warn("[stripe/webhook] Could not recompute the order's chef gratuity.", { orderNo: order.order_no, err })
  }

  if (!delivered.ok || !delivered.delivered) {
    console.warn("[stripe/webhook] Balance payment queued but not yet delivered to CRM.", {
      eventId: event.id,
      orderNo: order.order_no,
      error: delivered.ok ? undefined : delivered.error,
    })
    return { status: "queued_for_replay" }
  }

  return { status: "recorded" }
}

export async function POST(request: NextRequest) {
  const stripeSignature = request.headers.get("stripe-signature")
  if (!stripeSignature) {
    return NextResponse.json({ received: false, error: "Missing stripe-signature header." }, { status: 400 })
  }

  const webhookSecret = resolveStripeWebhookSecret()
  if (!webhookSecret) {
    const errorMessage = isPreBranchDeployment()
      ? "Missing Stripe webhook secret. Expected PRE_STRIPE_WEBHOOK_SECRET (or fallback STRIPE_WEBHOOK_SECRET)."
      : "Missing STRIPE_WEBHOOK_SECRET environment variable."
    return NextResponse.json(
      { received: false, error: errorMessage },
      { status: 500 },
    )
  }

  let stripe: Stripe
  try {
    stripe = getStripeServerClient()
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to initialize Stripe server client."
    return NextResponse.json({ received: false, error: message }, { status: 500 })
  }

  let event: Stripe.Event
  try {
    const payload = await request.text()
    event = stripe.webhooks.constructEvent(payload, stripeSignature, webhookSecret)
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid webhook signature."
    return NextResponse.json({ received: false, error: message }, { status: 400 })
  }

  const supabase = createServerSupabaseClient()
  if (!supabase) {
    return NextResponse.json({ received: false, error: "Supabase server client is not configured." }, { status: 500 })
  }

  const idempotencyResult = await registerEventForIdempotency(supabase, event)
  if (idempotencyResult === "duplicate") {
    return NextResponse.json({ received: true, duplicate: true, eventType: event.type }, { status: 200 })
  }
  if (idempotencyResult === "error") {
    return NextResponse.json({ received: false, error: "Failed to register webhook event idempotency." }, { status: 500 })
  }

  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session

      // Balance pay-links are NOT deposits — running them through the deposit
      // pipeline would fire the wrong ops email, the wrong GA4 conversion and
      // the wrong customer notification. They get their own path, which books
      // the money onto the order the link was minted against.
      if (session.metadata?.flow === "balance_payment") {
        const balanceResult = await handleBalancePaymentCompleted(supabase, event, session)
        // Always 200: the outbox owns retries, so a Stripe redelivery would
        // only re-run work that is already queued.
        return NextResponse.json(
          { received: true, eventType: event.type, flow: "balance_payment", ...balanceResult },
          { status: 200 },
        )
      }

      const result = await handleCheckoutSessionCompleted(supabase, session)
      if (!result.ok) {
        return NextResponse.json({ received: false, error: result.error }, { status: 500 })
      }

      const quoted = await leadQuotedTiers(supabase, session)
      const crmEnvelopeResult = buildDepositPaidEventEnvelope({
        stripeEventId: event.id,
        session,
        booking: result.bookingSnapshot,
        paymentIntentId: result.paymentIntentId,
        depositAmount: result.depositAmount,
        cardOnFile: result.cardOnFile ?? undefined,
        savedCard: result.depositCard ?? undefined,
        travel: result.lockTravel ?? undefined,
        quotedClosedTier: quoted.closedTier,
        quotedLadder: quoted.ladder,
      })

      let crmForwarded = false
      let crmRequestId: string | undefined
      let crmOutboxEventId: string | undefined
      let crmOutboxState: string | undefined
      let crmSkippedReason: string | undefined
      let crmError: string | undefined
      let crmAssignedOrderNo: string | undefined

      if (!crmEnvelopeResult.ok) {
        console.warn("[stripe/webhook] CRM forward was skipped:", {
          eventId: event.id,
          reason: crmEnvelopeResult.reason,
          detail: crmEnvelopeResult.detail,
        })
        crmSkippedReason = crmEnvelopeResult.reason
      } else {
        const enqueueResult = await enqueueCrmOutboxEvent(supabase, {
          eventId: crmEnvelopeResult.envelope.event_id,
          eventType: crmEnvelopeResult.envelope.event_type,
          payload: crmEnvelopeResult.envelope,
        })

        if (!enqueueResult.ok) {
          crmOutboxEventId = crmEnvelopeResult.envelope.event_id
          crmError = enqueueResult.error
          crmOutboxState = enqueueResult.conflict ? "conflict" : "enqueue_failed"
          console.error("[stripe/webhook] Failed to enqueue CRM outbox event:", {
            eventId: event.id,
            crmEventId: crmEnvelopeResult.envelope.event_id,
            conflict: enqueueResult.conflict,
            error: enqueueResult.error,
          })
        } else {
          crmOutboxEventId = enqueueResult.record.event_id
          const deliveryResult = await deliverCrmOutboxRecord(supabase, enqueueResult.record)
          if (!deliveryResult.ok) {
            crmError = deliveryResult.error
            crmOutboxState = "deliver_failed"
            console.error("[stripe/webhook] Failed to deliver CRM outbox event:", {
              eventId: event.id,
              crmEventId: enqueueResult.record.event_id,
              error: deliveryResult.error,
            })
          } else {
            crmOutboxState = deliveryResult.state
            crmRequestId = deliveryResult.requestId
            crmForwarded = deliveryResult.delivered
            crmAssignedOrderNo = extractCrmOrderNoFromResponseBody(deliveryResult.record.response_body)
            if (deliveryResult.delivered) {
              const leadId = asNonEmptyString(session.metadata?.lead_id)
              const crmOrderId = extractCrmOrderIdFromResponseBody(deliveryResult.record.response_body)
              if (leadId && crmOrderId) {
                await linkLeadToOrder(supabase, {
                  leadId,
                  orderId: crmOrderId,
                  orderNo: crmAssignedOrderNo,
                  eventTimeUnknown: isTimeUnknown(session.metadata?.event_time),
                })
              }
            }
            if (!deliveryResult.delivered) {
              console.warn("[stripe/webhook] CRM outbox delivery not completed in webhook path:", {
                eventId: event.id,
                crmEventId: enqueueResult.record.event_id,
                state: deliveryResult.state,
                reason: deliveryResult.reason,
                status: deliveryResult.status,
                error: deliveryResult.error,
              })
            }
          }
        }
      }

      const customerNotification = await sendCustomerDepositNotifications({
        session,
        updatedBookingId: result.updatedBookingId,
        bookingSnapshot: result.bookingSnapshot,
        crmAssignedOrderNo: crmAssignedOrderNo ?? null,
        depositAmount: result.depositAmount,
      })
      const opsNotification = await sendOpsDepositPaidNotification({
        session,
        bookingSnapshot: result.bookingSnapshot,
        updatedBookingId: result.updatedBookingId,
        crmAssignedOrderNo: crmAssignedOrderNo ?? null,
        paymentIntentId: result.paymentIntentId,
        depositAmount: result.depositAmount,
        savedCard: result.cardOnFile ?? result.depositCard,
        customerNotification,
        lockTravel: result.lockTravel,
      })

      if (!customerNotification.email.delivered && customerNotification.email.attempted) {
        console.error("[stripe/webhook] Failed to send deposit confirmation email to customer:", {
          eventId: event.id,
          bookingId: customerNotification.bookingId,
          error: customerNotification.email.error,
          skippedReason: customerNotification.email.skippedReason,
        })
      }

      if (!customerNotification.sms.delivered && customerNotification.sms.attempted) {
        console.error("[stripe/webhook] Failed to send deposit confirmation SMS to customer:", {
          eventId: event.id,
          bookingId: customerNotification.bookingId,
          error: customerNotification.sms.error,
          skippedReason: customerNotification.sms.skippedReason,
        })
      }

      if (!isOpsEmailEffectivelyHandled(opsNotification)) {
        console.error("[stripe/webhook] Failed to send ops deposit-paid notification:", {
          eventId: event.id,
          bookingId: customerNotification.bookingId,
          error: opsNotification.error,
          skippedReason: opsNotification.skippedReason,
        })
      }

      const serverTracking = shouldSuppressExternalNotifications()
        ? {
            attempted: false,
            delivered: false,
            skippedReason: "preview_mode_suppressed",
          }
        : await trackDepositCompletedServer({
            stripeEventId: event.id,
            checkoutSessionId: session.id,
            transactionId: result.paymentIntentId,
            bookingId: customerNotification.bookingId ?? result.updatedBookingId ?? session.metadata?.booking_id ?? null,
            value: result.depositAmount,
            currency: asNonEmptyString(session.currency),
            depositSource: asNonEmptyString(session.metadata?.deposit_source) ?? asNonEmptyString(session.metadata?.source),
          })

      // ChatGPT Ads gets the same deposit as a server-side conversion (their
      // EC4L). Only for bookings that carry a ChatGPT signal - an oppref
      // click id or a chatgpt/openai utm_source - so other customers' hashed
      // contact details never leave for a platform that did not send them.
      if (isChatgptCapiConfigured() && !shouldSuppressExternalNotifications()) {
        const attributionForCapi = readAttributionFromStripeMetadata(session.metadata)
        let bookingAttribution: { utm_source: string | null; oppref: string | null; email: string | null; phone: string | null; full_name: string | null; zip_code: string | null } | null = null
        if (result.updatedBookingId) {
          const { data } = await supabase
            .from("bookings")
            .select("utm_source, oppref, email, phone, full_name, zip_code")
            .eq("id", result.updatedBookingId)
            .maybeSingle()
          bookingAttribution = (data as typeof bookingAttribution) ?? null
        }
        const oppref = attributionForCapi.oppref ?? bookingAttribution?.oppref ?? null
        const utmSource = (attributionForCapi.utm_source ?? bookingAttribution?.utm_source ?? "").toLowerCase()
        if (oppref || utmSource.includes("chatgpt") || utmSource.includes("openai")) {
          const fullName = (session.customer_details?.name ?? bookingAttribution?.full_name ?? "").trim()
          const [firstName, ...rest] = fullName.split(/\s+/)
          const capi = await sendChatgptDepositConversion({
            eventId: result.paymentIntentId ?? session.id,
            amountCents: typeof session.amount_total === "number" ? session.amount_total : Math.round((result.depositAmount ?? 0) * 100),
            currency: asNonEmptyString(session.currency) ?? "USD",
            email: session.customer_details?.email ?? bookingAttribution?.email ?? null,
            phone: session.customer_details?.phone ?? bookingAttribution?.phone ?? null,
            firstName: firstName || null,
            lastName: rest.length ? rest.join(" ") : null,
            postalCode: bookingAttribution?.zip_code ?? null,
            oppref,
            occurredAtMs: (event.created ?? Math.floor(Date.now() / 1000)) * 1000,
          })
          if (capi.attempted && !capi.delivered) {
            console.error("[stripe/webhook] ChatGPT Ads CAPI order_created failed:", { eventId: event.id, status: capi.status, error: capi.error })
          }
        }
      }

      if (!serverTracking.delivered && serverTracking.attempted) {
        console.error("[stripe/webhook] Failed to send server-side GA4 deposit_completed:", {
          eventId: event.id,
          bookingId: customerNotification.bookingId,
          statusCode: serverTracking.statusCode,
          error: serverTracking.error,
        })
      }

      return NextResponse.json(
        {
          received: true,
          eventType: event.type,
          updatedBookingId: result.updatedBookingId,
          paymentIntentId: result.paymentIntentId,
          depositAmount: result.depositAmount,
          bookingSyncWarnings: result.bookingSyncWarnings,
          crmForwarded,
          crmRequestId,
          crmOutboxEventId,
          crmOutboxState,
          crmSkippedReason,
          crmError,
          crmAssignedOrderNo,
          customerNotification,
          opsNotification,
          serverTracking,
        },
        { status: 200 },
      )
    }

    case "charge.refunded": {
      const charge = event.data.object as Stripe.Charge
      const result = await handleChargeRefunded(supabase, charge)
      if (!result.ok) {
        return NextResponse.json({ received: false, error: result.error }, { status: 500 })
      }

      const crmEnvelopeResult = buildPaymentRefundedEventEnvelope({
        stripeEventId: event.id,
        charge,
        booking: result.bookingSnapshot,
        paymentIntentId: result.paymentIntentId,
        refundedAmount: result.refundedAmount,
      })

      let crmForwarded = false
      let crmRequestId: string | undefined
      let crmOutboxEventId: string | undefined
      let crmOutboxState: string | undefined
      let crmSkippedReason: string | undefined
      let crmError: string | undefined

      if (!crmEnvelopeResult.ok) {
        console.warn("[stripe/webhook] CRM refund forward was skipped:", {
          eventId: event.id,
          reason: crmEnvelopeResult.reason,
          detail: crmEnvelopeResult.detail,
        })
        crmSkippedReason = crmEnvelopeResult.reason
      } else {
        const enqueueResult = await enqueueCrmOutboxEvent(supabase, {
          eventId: crmEnvelopeResult.envelope.event_id,
          eventType: crmEnvelopeResult.envelope.event_type,
          payload: crmEnvelopeResult.envelope,
        })

        if (!enqueueResult.ok) {
          crmOutboxEventId = crmEnvelopeResult.envelope.event_id
          crmError = enqueueResult.error
          crmOutboxState = enqueueResult.conflict ? "conflict" : "enqueue_failed"
          console.error("[stripe/webhook] Failed to enqueue refunded CRM outbox event:", {
            eventId: event.id,
            crmEventId: crmEnvelopeResult.envelope.event_id,
            conflict: enqueueResult.conflict,
            error: enqueueResult.error,
          })
        } else {
          crmOutboxEventId = enqueueResult.record.event_id
          const deliveryResult = await deliverCrmOutboxRecord(supabase, enqueueResult.record)
          if (!deliveryResult.ok) {
            crmError = deliveryResult.error
            crmOutboxState = "deliver_failed"
            console.error("[stripe/webhook] Failed to deliver refunded CRM outbox event:", {
              eventId: event.id,
              crmEventId: enqueueResult.record.event_id,
              error: deliveryResult.error,
            })
          } else {
            crmOutboxState = deliveryResult.state
            crmRequestId = deliveryResult.requestId
            crmForwarded = deliveryResult.delivered
            if (!deliveryResult.delivered) {
              console.warn("[stripe/webhook] Refunded CRM outbox delivery not completed in webhook path:", {
                eventId: event.id,
                crmEventId: enqueueResult.record.event_id,
                state: deliveryResult.state,
                reason: deliveryResult.reason,
                status: deliveryResult.status,
                error: deliveryResult.error,
              })
            }
          }
        }
      }

      return NextResponse.json(
        {
          received: true,
          eventType: event.type,
          updated: result.updated,
          updatedBookingId: result.updatedBookingId,
          paymentIntentId: result.paymentIntentId,
          refundedAmount: result.refundedAmount,
          reason: "reason" in result ? result.reason : undefined,
          crmForwarded,
          crmRequestId,
          crmOutboxEventId,
          crmOutboxState,
          crmSkippedReason,
          crmError,
        },
        { status: 200 },
      )
    }

    default: {
      // Declines used to fall in here and vanish. They now land on the lead's
      // timeline and in somebody's inbox - see lib/payment-failure.ts.
      if (isPaymentFailureEvent(event.type)) {
        const failure = await handlePaymentFailure(supabase, event)
        return NextResponse.json({ received: true, eventType: event.type, ...failure }, { status: 200 })
      }
      return NextResponse.json({ received: true, eventType: event.type, ignored: true }, { status: 200 })
    }
  }
}
