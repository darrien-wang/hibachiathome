import type Stripe from "stripe"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { CrmCardOnFile } from "@/lib/crm-integration"
import { depositPaymentMethodConfiguration, isPaymentMethodConfigurationError, savedCardFromPaymentIntent } from "@/lib/lock-deposit"

// Every card payment leaves a card we can charge again (owner 2026-12-12: 「我们必须要留卡」,
// 「以后只要卡付 就得能够再次扣款」). James (RH-20261209-3795) paid his whole party through a workbench
// pay link on 12/9. Stripe kept him as a guest and did not save the card, so the 20% gratuity he agreed to
// on the phone after the party could not be charged: he had to be texted a link and pay it himself.
//
// The lock checkout already saved its card (lib/lock-deposit.ts, 2026-12-01). The balance checkouts now
// do the same: /pay with or without an order, the chef sheet's pay link (it opens /pay?o=) and the
// workbench pay link.
//   - payment_intent_data.setup_future_usage "off_session" on a Stripe Customer: the order's own when the
//     lock already made one (its cards stay together), else one Stripe makes when the customer pays (no
//     empty Customer for a checkout nobody finishes).
//   - Cards only, through the lock's payment method configuration: Apple Pay, Google Pay and Link off
//     (owner 2026-12-01, a real card number so the later charges go through). Without the configuration
//     the checkout stays card-only the old way, wallets showing, and the card is still saved.
//   - One sentence above the Pay button says the card stays on file.
// The webhook writes the card to the order's card columns, where the lock deposit's card goes.
//
// A later charge is made by the owner in the Stripe Dashboard (the customer, Create payment, the saved
// card), for an amount he has named.

/** Above the Pay button on Stripe's page (owner 2026-12-12). Plain ASCII. */
export const SAVED_CARD_CHECKOUT_MESSAGE =
  "This card stays on file for anything you add later, like more guests, extra time or gratuity."

const CUSTOMER_ID = /^cus_[A-Za-z0-9]+$/

/** A Stripe Customer id a checkout can reuse, or null (empty, a guest's gcus_ id, anything else). */
export function reusableCustomerId(raw: unknown): string | null {
  const id = typeof raw === "string" ? raw.trim() : ""
  return CUSTOMER_ID.test(id) ? id : null
}

export type SavedCardOptions = {
  /** The order's Stripe Customer, when it has one. */
  customerId?: string | null
  /** lib/lock-deposit.ts depositPaymentMethodConfiguration(): cards only, wallets off. */
  paymentMethodConfiguration?: string | null
  /** Also on the PaymentIntent, so the payment in the Dashboard says which order it is. */
  paymentIntentMetadata?: Record<string, string>
  paymentIntentDescription?: string
}

/**
 * A balance checkout's params with the card saved. `base` is the session as the route builds it (mode,
 * line items, urls, metadata); its payment method and customer fields are replaced here.
 */
export function withSavedCard(base: Stripe.Checkout.SessionCreateParams, opts: SavedCardOptions = {}): Stripe.Checkout.SessionCreateParams {
  const params: Stripe.Checkout.SessionCreateParams = { ...base }
  delete params.payment_method_types
  delete params.payment_method_configuration
  delete params.customer
  delete params.customer_creation
  delete params.customer_email

  const customerId = reusableCustomerId(opts.customerId)
  if (customerId) params.customer = customerId
  else params.customer_creation = "always"

  const intentMetadata = { ...(base.payment_intent_data?.metadata ?? {}), ...(opts.paymentIntentMetadata ?? {}) }
  params.payment_intent_data = {
    ...(base.payment_intent_data ?? {}),
    setup_future_usage: "off_session",
    ...(opts.paymentIntentDescription ? { description: opts.paymentIntentDescription } : {}),
    ...(Object.keys(intentMetadata).length > 0 ? { metadata: intentMetadata } : {}),
  }
  params.custom_text = { ...(base.custom_text ?? {}), submit: { message: SAVED_CARD_CHECKOUT_MESSAGE } }

  const pmc = opts.paymentMethodConfiguration ?? null
  if (pmc) {
    // Stripe refuses payment_method_types next to a configuration. Link stays hidden even if someone
    // turns it on in that configuration later.
    params.payment_method_configuration = pmc
    params.wallet_options = { link: { display: "never" } }
  } else {
    delete params.wallet_options
    params.payment_method_types = ["card"]
  }
  return params
}

/** The payment method configuration for balance checkouts: the lock's, read the same way. */
export function balancePaymentMethodConfiguration(env: Record<string, string | undefined> = process.env, pre = false): string | null {
  return depositPaymentMethodConfiguration(env, pre)
}

/** Stripe does not know the customer: deleted, or a live id on a pre deployment's test key. */
export function isCustomerError(error: unknown): boolean {
  const e = error && typeof error === "object" ? (error as { param?: unknown; message?: unknown }) : null
  if (!e) return false
  return e.param === "customer" || /no such customer/i.test(String(e.message ?? ""))
}

type CheckoutCreator = { checkout: { sessions: { create: (params: Stripe.Checkout.SessionCreateParams) => Promise<Stripe.Checkout.Session> } } }

/**
 * Opens the checkout and gives up only what Stripe refuses. A configuration it does not know (deleted,
 * the other mode's id) falls back to card-only, wallets showing; a customer it does not know falls back
 * to a Customer made at payment. The card is saved either way.
 */
export async function createSavedCardCheckout(
  stripe: CheckoutCreator,
  base: Stripe.Checkout.SessionCreateParams,
  opts: SavedCardOptions,
  tag: string,
): Promise<Stripe.Checkout.Session> {
  let current: SavedCardOptions = { ...opts }
  for (let attempt = 0; ; attempt++) {
    try {
      return await stripe.checkout.sessions.create(withSavedCard(base, current))
    } catch (error) {
      if (attempt >= 2) throw error
      const message = error instanceof Error ? error.message : String(error)
      if (current.paymentMethodConfiguration && isPaymentMethodConfigurationError(error)) {
        console.error(`[${tag}] Stripe refused the payment method configuration; this checkout opened card-only, Apple Pay and Google Pay included.`, {
          paymentMethodConfiguration: current.paymentMethodConfiguration,
          error: message,
        })
        current = { ...current, paymentMethodConfiguration: null }
        continue
      }
      if (reusableCustomerId(current.customerId) && isCustomerError(error)) {
        console.error(`[${tag}] Stripe does not know the order's customer; this checkout makes a new one.`, {
          customerId: current.customerId,
          error: message,
        })
        current = { ...current, customerId: null }
        continue
      }
      throw error
    }
  }
}

/** The order's Stripe Customer (the lock deposit's, or an earlier balance payment's). Never throws. */
export async function orderStripeCustomerId(supabase: SupabaseClient | null, orderId: string | null | undefined): Promise<string | null> {
  if (!supabase || !orderId) return null
  try {
    const { data } = await supabase.from("orders").select("stripe_customer_id").eq("id", orderId).maybeSingle()
    return reusableCustomerId((data as { stripe_customer_id?: unknown } | null)?.stripe_customer_id)
  } catch {
    return null
  }
}

/**
 * The order's card columns for a card saved with a balance payment: the same columns the lock deposit
 * fills. Null unless the card really is on a Customer (a payment made before this change, or one Stripe
 * did not save, leaves the order as it was).
 */
export function orderCardUpdate(card: CrmCardOnFile | null | undefined, nowIso: string): Record<string, string | null> | null {
  if (!card?.customerId || !card.paymentMethodId) return null
  return {
    stripe_customer_id: card.customerId,
    stripe_payment_method_id: card.paymentMethodId,
    card_brand: card.brand ?? null,
    card_last4: card.last4 ?? null,
    card_funding: card.funding ?? null,
    card_on_file_at: nowIso,
  }
}

type IntentReader = { paymentIntents: { retrieve: (id: string, params?: Stripe.PaymentIntentRetrieveParams) => Promise<Stripe.PaymentIntent> } }

/**
 * Reads the card a completed balance checkout saved and writes it to the order. Never throws: the
 * payment is booked whatever happens here.
 */
export async function saveBalanceCardToOrder(input: {
  stripe: IntentReader
  supabase: SupabaseClient
  orderId: string
  paymentIntentId: string | null | undefined
  sessionCustomer: Stripe.Checkout.Session["customer"]
  nowIso?: string
}): Promise<{ saved: boolean; card?: CrmCardOnFile; reason?: string }> {
  if (!input.paymentIntentId) return { saved: false, reason: "no_payment_intent" }
  const sessionCustomerId =
    typeof input.sessionCustomer === "string" ? input.sessionCustomer : input.sessionCustomer?.id ?? undefined
  try {
    const intent = await input.stripe.paymentIntents.retrieve(input.paymentIntentId, { expand: ["payment_method"] })
    const pm = intent.payment_method && typeof intent.payment_method === "object" ? intent.payment_method : null
    // Saved means attached to a Customer; a payment that did not save its card has none.
    const attachedTo = pm ? (typeof pm.customer === "string" ? pm.customer : pm.customer?.id ?? null) : null
    if (!attachedTo) return { saved: false, reason: "card_not_saved" }
    const card = savedCardFromPaymentIntent(intent, sessionCustomerId ?? attachedTo)
    const update = orderCardUpdate(card, input.nowIso ?? new Date().toISOString())
    if (!update) return { saved: false, reason: "card_incomplete" }
    const { error } = await input.supabase.from("orders").update(update).eq("id", input.orderId)
    if (error) return { saved: false, reason: `order_update_failed:${error.message}` }
    return { saved: true, card }
  } catch (error) {
    return { saved: false, reason: `read_failed:${error instanceof Error ? error.message : String(error)}` }
  }
}
