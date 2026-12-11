import { randomUUID } from "node:crypto"
import { resolveAdminActor } from "@/lib/admin-auth"
import { type NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { sendCrmEventEnvelope, type CrmEventEnvelope } from "@/lib/crm-integration"
import { isPlaceholderName } from "@/lib/leads"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// Staff-only: confirm an off-Stripe deposit (cash; Venmo / Zelle only on legacy orders) and promote
// the lead to a real order. Deposit is THE promotion event regardless of
// channel, so this emits the same order.deposit_paid envelope the Stripe
// webhook emits — same ingest, same RH- number minting, same audit trail.
// Policy per design review: record operator + proof link now (audit-first),
// approval flow only if misuse ever shows up.
async function isAuthorized(request: NextRequest): Promise<boolean> {
  return (await resolveAdminActor(request)) !== null
}

// "venmo" / "zelle": legacy rows only - not customer rails since 2026-10-06 (D-1006-06).
// "none": the owner books the date with no card and no deposit (2026-11-21, a same-day party:
// 「就不用他留卡了」). It goes in as a $0 card_on_file lock without a card - the order system takes
// that as "no deposit required" and puts nothing in the payments ledger - so the order exists, nothing
// pretends to be paid, and the customer pays on the day.
// "airbnb": a party booked and paid in full on Airbnb Services (D-1117-01, leads SKILL §7). Airbnb keeps
// the guest's phone and email to itself, so neither is needed - the Airbnb confirmation code stands in as
// the contact key. The amount is what Airbnb pays us - the Total on Airbnb's reservation page, its 15%
// already off (owner 2026-12-10 「以后airbnb的invoice也要按照实际到手」) - so the order goes in paid in full at
// the payout; whoever enters the menu puts the rest of the menu price on as a "Special rate" line, and the
// partner settlement counts this payment as ours (lib/partner-settlement.ts). Nothing the customer or a
// partner reads says Airbnb (「我不希望有airbnb的标记…这样外包公司就不知道我们的渠道了」): orders.notes is
// printed on the invoice, so the paid-on-Airbnb line goes to internal_notes (desk's AIRBNB_PAID reads it
// there), and the prep note says paid in full without naming the platform.
const CHANNELS = ["venmo", "zelle", "cash", "other", "none", "airbnb"] as const
type Channel = (typeof CHANNELS)[number]

const AIRBNB_CODE = /^[A-Z0-9]{6,12}$/
// Tips (owner 2026-11-21 「小费需要提一下 这个不包括师傅的小费 一般建议20%」): the desk tells the guest once in
// Airbnb messages, as the guest's choice - a mandatory fee would have to be in the Airbnb price (help 2799).
const AIRBNB_PREP_NOTE = "客人已在网上付清，现场不收钱，不发付款链接。小费不含在价里，我们跟客人说过（建议 20%，客人自愿），现场不用再提，客人给就收。"

function dollars(amount: number): string {
  return Number.isInteger(amount) ? String(amount) : amount.toFixed(2)
}

function asTrimmed(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const t = value.trim()
  return t ? t : undefined
}

function phoneDigits(value: string | undefined): string | undefined {
  if (!value) return undefined
  const digits = value.replace(/\D/g, "")
  if (digits.length === 11 && digits.startsWith("1")) return digits.slice(1)
  return digits.length === 10 ? digits : undefined
}

export async function POST(request: NextRequest) {
  if (!(await isAuthorized(request))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  }

  let body: {
    leadId?: string
    customerName?: string
    email?: string
    phone?: string
    eventDate?: string
    eventTime?: string
    eventAddress?: string
    adults?: number
    kids?: number
    amount?: number
    channel?: string
    airbnbCode?: string
    proofUrl?: string
    operator?: string
  }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 })
  }

  const customerName = asTrimmed(body.customerName)
  const email = asTrimmed(body.email)
  const phone = asTrimmed(body.phone)
  const eventDate = asTrimmed(body.eventDate)
  const eventTime = asTrimmed(body.eventTime) ?? "18:00"
  const channel = (asTrimmed(body.channel)?.toLowerCase() ?? "") as Channel
  const amount = Number(body.amount)
  const operator = asTrimmed(body.operator) ?? "staff"
  const proofUrl = asTrimmed(body.proofUrl)
  const airbnb = channel === "airbnb"
  const airbnbCode = asTrimmed(body.airbnbCode)?.toUpperCase()

  if (!customerName) return NextResponse.json({ error: "customerName is required" }, { status: 400 })
  if (airbnb && (!airbnbCode || !AIRBNB_CODE.test(airbnbCode))) {
    return NextResponse.json({ error: "airbnbCode (the Airbnb confirmation code) is required for an Airbnb booking" }, { status: 400 })
  }
  if (!email && !phone && !airbnb) return NextResponse.json({ error: "email or phone is required" }, { status: 400 })
  if (!eventDate || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
    return NextResponse.json({ error: "eventDate must be YYYY-MM-DD" }, { status: 400 })
  }
  if (!/^\d{2}:\d{2}$/.test(eventTime)) {
    return NextResponse.json({ error: "eventTime must be HH:mm" }, { status: 400 })
  }
  if (!CHANNELS.includes(channel)) {
    return NextResponse.json({ error: `channel must be one of ${CHANNELS.join("/")}` }, { status: 400 })
  }
  const noCard = channel === "none"
  if (noCard ? amount !== 0 && Number.isFinite(amount) : !Number.isFinite(amount) || amount <= 0 || amount > 20000) {
    return NextResponse.json({ error: noCard ? "a no-card booking takes amount 0" : "amount must be between 0 and 20000" }, { status: 400 })
  }

  const amountCents = noCard ? 0 : Math.round(amount * 100)
  // Wall-clock-as-UTC, the convention the rest of the pipeline already uses
  // (explicit Z so a dev server in another timezone can't shift the time).
  const eventStart = new Date(`${eventDate}T${eventTime}:00Z`)
  if (Number.isNaN(eventStart.getTime())) {
    return NextResponse.json({ error: "invalid event date/time" }, { status: 400 })
  }

  const leadId = asTrimmed(body.leadId)
  const externalOrderId = leadId ?? `manual_${randomUUID()}`
  const nowIso = new Date().toISOString()
  // Deterministic payment id: an accidental double submit upserts the same
  // payment row on the invoice side instead of double-counting the deposit.
  const contactKey = phoneDigits(phone) ?? email ?? (airbnb ? `airbnb_${airbnbCode}` : "unknown")
  const externalPaymentId = `manual_${channel}_${contactKey}_${eventDate}_${amountCents}`.slice(0, 80)

  const envelope = {
    event_id: `evt_manual_deposit_${randomUUID()}`,
    event_type: "order.deposit_paid",
    occurred_at: nowIso,
    source: "official_website",
    order: {
      external_order_id: externalOrderId,
      customer_name: customerName,
      customer_phone: phone,
      customer_email: email,
      event_start: eventStart.toISOString(),
      event_timezone: "America/Los_Angeles",
      event_address: asTrimmed(body.eventAddress),
      guest_adult_count: Number.isFinite(body.adults) ? Math.max(0, Math.trunc(body.adults as number)) : undefined,
      guest_child_count: Number.isFinite(body.kids) ? Math.max(0, Math.trunc(body.kids as number)) : undefined,
      notes: noCard
        ? "No card needed to hold the date; the total is paid at the party." // the customer reads the notes
        : airbnb
          ? undefined // printed on the invoice: the Airbnb line goes to internal_notes below
          : `Deposit confirmed manually via ${channel} in the order workbench.`,
    },
    payment: {
      external_payment_id: externalPaymentId,
      type: noCard ? "card_on_file" : "deposit",
      status: "paid",
      amount_cents: amountCents,
      currency: "USD",
      provider: "other",
      paid_at: nowIso,
      transaction_ref: noCard ? "manual:no_card" : airbnb ? `airbnb:${airbnbCode}` : `manual:${channel}`,
    },
    metadata: {
      manual_entry: true,
      entry_surface: "orders_workbench",
      channel,
      operator,
      proof_url: proofUrl,
      lead_id: leadId,
      ...(airbnb ? { airbnb_code: airbnbCode } : {}),
    },
  }

  const delivery = await sendCrmEventEnvelope({ envelope: envelope as unknown as CrmEventEnvelope })
  if (!delivery.attempted || !delivery.delivered) {
    const detail = delivery.attempted ? delivery.error ?? `http_${delivery.status}` : delivery.detail ?? delivery.reason
    return NextResponse.json({ ok: false, error: `CRM ingest failed: ${detail}` }, { status: 502 })
  }

  const responseBody = delivery.body as { data?: { order_id?: string; order_no?: string } } | undefined
  const orderId = responseBody?.data?.order_id
  const orderNo = responseBody?.data?.order_no

  // Best-effort linkage + audit; the order itself is already created above.
  const supabase = createServerSupabaseClient()
  if (supabase && orderId) {
    const { data: existing } = await supabase.from("orders").select("source_metadata, prep_note, internal_notes").eq("id", orderId).maybeSingle()
    const mergedMetadata = {
      ...((existing?.source_metadata as Record<string, unknown>) ?? {}),
      manual_deposit: true,
      deposit_channel: channel,
      operator,
      ...(proofUrl ? { deposit_proof_url: proofUrl } : {}),
      ...(airbnb ? { airbnb_code: airbnbCode, airbnb_payout_cents: amountCents } : {}),
      ...(leadId ? { lead_id: leadId, lead_link_method: "manual_deposit_confirm", lead_linked_at: nowIso } : {}),
    }
    // An Airbnb party's prep note starts with the paid-on-Airbnb line (SKILL §7); a note already there stays.
    const prepNote = airbnb && !String(existing?.prep_note ?? "").trim() ? { prep_note: AIRBNB_PREP_NOTE } : {}
    // Staff-only record of the Airbnb booking (desk's AIRBNB_PAID reads "Airbnb Services"); a line already there stays.
    const paidLine = airbnb ? `Airbnb Services · ${airbnbCode} · 已在 Airbnb 付清，到手 $${dollars(amount)}` : ""
    const internalNow = String(existing?.internal_notes ?? "").trim()
    const internalNote = paidLine && !internalNow.includes(paidLine) ? { internal_notes: internalNow ? `${internalNow}\n${paidLine}` : paidLine } : {}
    await supabase.from("orders").update({ source_metadata: mergedMetadata, ...prepNote, ...internalNote }).eq("id", orderId)
    await supabase.from("order_events").insert({
      order_id: orderId,
      actor: `admin:${operator}`,
      action: "manual_deposit_confirmed",
      metadata: {
        channel,
        amount_cents: amountCents,
        proof_url: proofUrl ?? null,
        lead_id: leadId ?? null,
        external_payment_id: externalPaymentId,
        ...(airbnb ? { airbnb_code: airbnbCode } : {}),
      },
    })
    if (leadId) {
      await supabase.from("leads").update({ status: "won", updated_at: nowIso }).eq("id", leadId).neq("status", "won")
      // The deposit form is often the first place the customer types a name;
      // a lead that only ever had a phone number gets it now (2026-09-21).
      const { data: leadRow } = await supabase.from("leads").select("full_name").eq("id", leadId).maybeSingle()
      if (leadRow && isPlaceholderName(leadRow.full_name) && !isPlaceholderName(customerName)) {
        await supabase.from("leads").update({ full_name: customerName, updated_at: nowIso }).eq("id", leadId)
        await supabase.from("lead_touchpoints").insert({
          lead_id: leadId,
          touchpoint_type: "agent_edit",
          touchpoint_source: "admin_dashboard",
          raw_payload_json: { actor: "system:name_from_deposit", note: "姓名从押金登记补回", before: { full_name: leadRow.full_name }, after: { full_name: customerName } },
          occurred_at: nowIso,
        })
      }
    }
  }

  return NextResponse.json({ ok: true, orderId, orderNo })
}
