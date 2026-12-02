import type Stripe from "stripe"
import { FREE_CHANGE_HOURS, LOCK_DEPOSIT, LOCK_DEPOSIT_FROM, LOCK_LATE_CANCEL_FEE } from "@/config/pricing-rules"
import type { CrmCardOnFile } from "@/lib/crm-integration"
import { formatUiDateShort } from "@/lib/date-display"

// The lock deposit (owner 2026-12-01, final at 22:4x: $9.90; for bookings made from 2026-12-02).
//
// From 2026-10-06 (D-1006-04) the lock saved a card and charged nothing: Stripe Checkout in setup mode.
// Now the lock charges LOCK_DEPOSIT in payment mode, and the same card is kept for charges made later
// without the customer - the late-cancel fee, the bill after the party - through
// payment_intent_data.setup_future_usage "off_session" on a Stripe Customer. The webhook writes that card
// exactly where the card-on-file flow wrote it (the booking's card columns, the CRM order's card_on_file)
// and the deposit as a paid deposit, so the order is paid_verified, the invoice's deposit line is the
// deposit and the balance after the party is the total less it.
//
// Terms (owner 2026-12-01): the deposit comes off the total; moving the date with at least 48 hours'
// notice is free and the deposit moves with it; the deposit is not refunded on a cancellation (weather
// included), and a cancellation inside 48 hours adds LOCK_LATE_CANCEL_FEE on the saved card ($199.90 in
// all). Bookings locked with a card on file before LOCK_DEPOSIT_FROM keep their own terms: free to cancel
// up to 48 hours, LATE_CANCEL_FEE ($99) inside - a separate constant.
//
// Apple Pay and Google Pay are off on this checkout only (owner: a real card number, so the later charges
// go through). Checkout cannot hide them per session: wallet_options knows only Link, and
// excluded_payment_method_types cannot name a wallet. A payment method configuration can, so one is made
// in the Stripe Dashboard (cards on, everything else off) and its id goes in STRIPE_DEPOSIT_PMC_ID (a pre
// deployment on its own test key: PRE_STRIPE_DEPOSIT_PMC_ID). Until that is set, or if Stripe refuses it,
// the checkout stays card-only the old way (payment_method_types ["card"]), wallets included.
// The balance page (/pay) is not touched either way.

export const LOCK_DEPOSIT_CENTS = Math.round(LOCK_DEPOSIT * 100)
/** Marker on the lock's Checkout Session and its PaymentIntent (decline alerts read it off the PaymentIntent). */
export const LOCK_DEPOSIT_POLICY = "lock_deposit"
/** Env var with the Dashboard payment method configuration for the lock checkout (pmc_...). */
export const DEPOSIT_PMC_ENV = "STRIPE_DEPOSIT_PMC_ID"
/** The same for a pre deployment on its own (test-mode) key: a configuration id belongs to one Stripe mode. */
export const PRE_DEPOSIT_PMC_ENV = "PRE_STRIPE_DEPOSIT_PMC_ID"

/** "$9.90", "$190": cents only when there are some. */
export function usdText(amount: number): string {
  return Number.isInteger(amount) ? `$${amount}` : `$${amount.toFixed(2)}`
}

/** The deposit as customers read it: "$9.90". */
export const LOCK_DEPOSIT_TEXT = usdText(LOCK_DEPOSIT)
/** The late-cancel fee of a deposit booking as customers read it: "$190". */
export const LOCK_LATE_FEE_TEXT = usdText(LOCK_LATE_CANCEL_FEE)

/** The change and cancellation half of the terms, for texts that have already said what the deposit is. */
export const LOCK_CHANGE_TERMS =
  `Moving the date is free with at least ${FREE_CHANGE_HOURS} hours' notice; the deposit isn't refundable if you cancel, ` +
  `and cancelling inside ${FREE_CHANGE_HOURS} hours adds a ${LOCK_LATE_FEE_TEXT} fee.`

/**
 * The standard sentence: said once to a customer, when the lock link is first handed over (leads skill,
 * replaces D-1107-01's "It just saves a card, and nothing is charged today ..."). Plain ASCII for SMS.
 */
export const LOCK_DEPOSIT_TERMS = `A ${LOCK_DEPOSIT_TEXT} deposit locks the date, and it comes off your total. ${LOCK_CHANGE_TERMS}`

/** Above the Pay button on Stripe's page: the terms, and what the saved card is for. */
export const LOCK_CHECKOUT_MESSAGE = `${LOCK_DEPOSIT_TERMS} This card stays on file for that fee, and for the rest of your total after the party if you pay by card.`

/** A machine-written text's lock-link line (the site's automatic quote, the workbench quote tool): what the link takes. */
export function lockLinkLine(url: string): string {
  return `You can lock your date here with a ${LOCK_DEPOSIT_TEXT} deposit, which comes off your total: ${url}`
}

const pmcId = (raw: string | undefined): string | null => {
  const id = (raw ?? "").trim()
  return /^pmc_[A-Za-z0-9]+$/.test(id) ? id : null
}

/**
 * The payment method configuration for this deployment, or null (unset, or not a pmc_ id). A pre deployment
 * mirrors lib/stripe-env.ts: on its own key (PRE_STRIPE_SECRET_KEY, test mode) it reads only
 * PRE_STRIPE_DEPOSIT_PMC_ID, because a live configuration on a test key makes every lock checkout fail.
 */
export function depositPaymentMethodConfiguration(env: Record<string, string | undefined> = process.env, pre = false): string | null {
  if (pre) {
    const own = pmcId(env[PRE_DEPOSIT_PMC_ENV])
    if (own || (env.PRE_STRIPE_SECRET_KEY ?? "").trim()) return own
  }
  return pmcId(env[DEPOSIT_PMC_ENV])
}

/** Stripe refused the configuration (deleted, wrong mode, mistyped): the checkout can still open card-only. */
export function isPaymentMethodConfigurationError(error: unknown): boolean {
  const e = error && typeof error === "object" ? (error as { param?: unknown; message?: unknown }) : null
  if (!e) return false
  return e.param === "payment_method_configuration" || /payment[_ ]method[_ ]configuration/i.test(String(e.message ?? ""))
}

/** What the customer pays on the day, in dollars: the quoted total less the deposit, never below zero. */
export function restAfterDeposit(total: number, deposit: number = LOCK_DEPOSIT): number {
  if (!Number.isFinite(total)) return 0
  return Math.max(0, Math.round((total - deposit) * 100) / 100)
}

/**
 * The lock's Stripe Checkout Session: the deposit in payment mode on the Customer the route just created,
 * the card saved for later charges, wallets hidden when the payment method configuration is set.
 */
export function buildLockCheckoutParams(input: {
  customerId: string
  currency: string
  successUrl: string
  cancelUrl: string
  /** The route's metadata (booking, lead, party, attribution); the policy marker is added here. */
  metadata: Record<string, string>
  /** The party date (YYYY-MM-DD), named under the item on Stripe's page. */
  eventDate?: string
  paymentMethodConfiguration?: string | null
}): Stripe.Checkout.SessionCreateParams {
  const metadata: Record<string, string> = { ...input.metadata, deposit_policy: LOCK_DEPOSIT_POLICY }
  const day = input.eventDate && /^\d{4}-\d{2}-\d{2}$/.test(input.eventDate) ? formatUiDateShort(input.eventDate) : ""
  const params: Stripe.Checkout.SessionCreateParams = {
    mode: "payment",
    customer: input.customerId,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: input.currency,
          unit_amount: LOCK_DEPOSIT_CENTS,
          product_data: {
            name: "Real Hibachi date-lock deposit",
            description: day ? `Locks ${day}. It comes off your party total.` : "It comes off your party total.",
          },
        },
      },
    ],
    payment_intent_data: {
      // Kept on the Customer for charges made without the customer: the late-cancel fee, the bill after the party.
      setup_future_usage: "off_session",
      description: "Real Hibachi date-lock deposit",
      metadata,
    },
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    metadata,
    custom_text: { submit: { message: LOCK_CHECKOUT_MESSAGE } },
  }
  const pmc = input.paymentMethodConfiguration ?? null
  if (pmc) {
    // Cards only, set in the Dashboard (Apple Pay, Google Pay and Link off). Stripe refuses
    // payment_method_types next to a configuration, so it is left out; Link stays hidden even if
    // someone turns it on in that configuration later.
    params.payment_method_configuration = pmc
    params.wallet_options = { link: { display: "never" } }
  } else {
    params.payment_method_types = ["card"]
  }
  return params
}

/** The card the deposit's PaymentIntent saved (payment_method expanded), in the shape the card-on-file flow stores. */
export function savedCardFromPaymentIntent(intent: Stripe.PaymentIntent, sessionCustomerId?: string): CrmCardOnFile {
  const pm = intent.payment_method && typeof intent.payment_method === "object" ? intent.payment_method : null
  const funding = pm?.card?.funding
  const customer = intent.customer
  return {
    customerId: sessionCustomerId ?? (typeof customer === "string" ? customer : customer?.id ?? undefined),
    paymentMethodId: pm?.id ?? (typeof intent.payment_method === "string" ? intent.payment_method : undefined),
    brand: pm?.card?.brand ?? undefined,
    last4: pm?.card?.last4 ?? undefined,
    funding: funding === "credit" || funding === "debit" || funding === "prepaid" ? funding : "unknown",
    wallet: pm?.card?.wallet?.type ?? undefined,
  }
}

/**
 * The booking row's columns for a completed lock, as the webhook writes them: a card-on-file lock ($0,
 * setup mode) or a deposit lock (deposit paid, card saved). Both keep the card in the same columns.
 */
export function lockBookingUpdate(input: {
  sessionId: string
  paymentIntentId?: string
  /** Dollars charged at checkout; 0 for a card on file. */
  depositAmount?: number
  /** Setup-mode lock (D-1006-04): the card is saved, nothing is charged. */
  cardOnFile?: CrmCardOnFile | null
  /** Payment-mode lock: the card saved with the paid deposit. */
  depositCard?: CrmCardOnFile | null
  nowIso: string
}): Record<string, unknown> {
  const update: Record<string, unknown> = {
    deposit_status: "paid",
    status: "confirmed",
    stripe_session_id: input.sessionId,
    updated_at: input.nowIso,
  }
  const depositAmount = input.cardOnFile ? 0 : input.depositAmount
  if (typeof depositAmount === "number") {
    update.deposit_amount = depositAmount
    update.deposit = Math.round(depositAmount)
  }
  if (input.paymentIntentId) update.payment_intent_id = input.paymentIntentId
  const card = input.cardOnFile ?? input.depositCard ?? null
  if (card) {
    update.stripe_customer_id = card.customerId ?? null
    update.stripe_payment_method_id = card.paymentMethodId ?? null
    update.card_brand = card.brand ?? null
    update.card_last4 = card.last4 ?? null
    update.card_funding = card.funding ?? null
    update.card_on_file_at = input.nowIso
  }
  return update
}

/** "VISA ····4242 · debit · apple_pay" for the ops email; "" when nothing is known. */
export function describeSavedCard(card: CrmCardOnFile | null | undefined): string {
  if (!card || (!card.paymentMethodId && !card.last4)) return ""
  const head = `${(card.brand ?? "card").toUpperCase()}${card.last4 ? ` ····${card.last4}` : ""}`
  const funding = card.funding === "debit" || card.funding === "prepaid" ? card.funding : ""
  return [head, funding, card.wallet ?? ""].filter(Boolean).join(" · ")
}

// ---- cancellation terms ------------------------------------------------------------------

/**
 * "lock_deposit": the deposit is kept and inside 48 hours LOCK_LATE_CANCEL_FEE more;
 * "card_on_file": free to 48 hours, LATE_CANCEL_FEE inside.
 */
export type CancelTerms = "lock_deposit" | "card_on_file"

const PT_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" })

/**
 * Which terms a booking was made under. The deposit terms need both a deposit actually paid and a booking
 * made on or after LOCK_DEPOSIT_FROM (Pacific): a card-on-file lock has no deposit whatever its date, and an
 * old $19.90 deposit is from before. Anything unreadable falls back to the older, gentler terms.
 */
export function cancelTermsOf(order: { deposit_paid_total_cents?: number | null; created_at?: string | null }): CancelTerms {
  const deposit = Number(order.deposit_paid_total_cents ?? 0)
  const created = order.created_at ? Date.parse(order.created_at) : NaN
  if (!(deposit > 0) || !Number.isFinite(created)) return "card_on_file"
  return PT_DAY.format(new Date(created)) >= LOCK_DEPOSIT_FROM ? "lock_deposit" : "card_on_file"
}
