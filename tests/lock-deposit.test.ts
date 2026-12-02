// Layer-1 self-test: the $9.90 lock deposit (owner 2026-12-01, bookings from 2026-12-02).
// The checkout the lock opens, what the webhook writes when it is paid, what the order system is told,
// the balance that follows, and which cancellation terms a booking falls under. Nothing here reaches
// Stripe, the database or the order system: every function under test is pure.
//   npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import type Stripe from "stripe"
import { buildDepositPaidEventEnvelope } from "../lib/crm-integration"
import {
  DEPOSIT_PMC_ENV,
  LOCK_CHANGE_TERMS,
  LOCK_CHECKOUT_MESSAGE,
  LOCK_DEPOSIT_CENTS,
  LOCK_DEPOSIT_POLICY,
  LOCK_DEPOSIT_TERMS,
  buildLockCheckoutParams,
  cancelTermsOf,
  depositPaymentMethodConfiguration,
  describeSavedCard,
  isPaymentMethodConfigurationError,
  lockBookingUpdate,
  lockLinkLine,
  restAfterDeposit,
  savedCardFromPaymentIntent,
} from "../lib/lock-deposit"
import { ledgerProjection } from "../lib/payment-ledger"
import { readFailure } from "../lib/payment-failure"
import { voiceHits } from "../lib/voice-check"
import { computeQuote, quoteSms } from "../components/admin/workbench/quote-tool"
import { DEFAULT_SETTINGS } from "../lib/workbench-settings-shared"

const META = { booking_id: "RH-20261213-0001", lead_id: "00000000-0000-4000-8000-0000000000c1", deposit_amount: "9.90", terms: "2026-12-02.2" }
const base = {
  customerId: "cus_test",
  currency: "usd",
  successUrl: "https://www.realhibachi.com/deposit/success?session_id={CHECKOUT_SESSION_ID}",
  cancelUrl: "https://www.realhibachi.com/deposit/cancel",
  metadata: META,
  eventDate: "2026-12-12",
}

// ---- the checkout ---------------------------------------------------------------------------

test("lock checkout · $9.90 in payment mode on the Customer, the card kept for charges made later", () => {
  const p = buildLockCheckoutParams({ ...base, paymentMethodConfiguration: null })
  assert.equal(p.mode, "payment")
  assert.equal(p.customer, "cus_test")
  assert.equal(LOCK_DEPOSIT_CENTS, 990)
  assert.deepEqual(p.line_items, [
    {
      quantity: 1,
      price_data: {
        currency: "usd",
        unit_amount: 990,
        product_data: { name: "Real Hibachi date-lock deposit", description: "Locks Sat, Dec 12. It comes off your party total." },
      },
    },
  ])
  assert.equal(p.payment_intent_data?.setup_future_usage, "off_session")
  // The marker rides on the session (webhook) and on the PaymentIntent (decline alerts), with the route's metadata.
  assert.deepEqual(p.metadata, { ...META, deposit_policy: LOCK_DEPOSIT_POLICY })
  assert.deepEqual(p.payment_intent_data?.metadata, { ...META, deposit_policy: LOCK_DEPOSIT_POLICY })
  // Not a setup session any more: no SetupIntent data, no card_on_file marker for the webhook to misread.
  assert.equal("setup_intent_data" in p, false)
  assert.equal("card_on_file" in (p.metadata ?? {}), false)
  assert.equal((p.custom_text?.submit as { message?: string } | undefined)?.message, LOCK_CHECKOUT_MESSAGE)
  // Without the Dashboard configuration it stays card-only the old way: no Link, wallets still possible.
  assert.deepEqual(p.payment_method_types, ["card"])
  assert.equal(p.payment_method_configuration, undefined)
})

test("lock checkout · with the payment method configuration the wallets go: cards only, Link hidden too", () => {
  const p = buildLockCheckoutParams({ ...base, paymentMethodConfiguration: "pmc_1QdepositCardsOnly" })
  assert.equal(p.payment_method_configuration, "pmc_1QdepositCardsOnly")
  assert.deepEqual(p.wallet_options, { link: { display: "never" } })
  // Stripe refuses payment_method_types next to a configuration.
  assert.equal(p.payment_method_types, undefined)
  assert.equal(p.payment_intent_data?.setup_future_usage, "off_session")
  // No date on the link: the item still says where the money goes.
  const undated = buildLockCheckoutParams({ ...base, eventDate: undefined })
  assert.equal(undated.line_items?.[0].price_data?.product_data?.description, "It comes off your party total.")
})

test("lock checkout · the configuration id comes from STRIPE_DEPOSIT_PMC_ID, and pre on a test key reads its own", () => {
  assert.equal(DEPOSIT_PMC_ENV, "STRIPE_DEPOSIT_PMC_ID")
  assert.equal(depositPaymentMethodConfiguration({ STRIPE_DEPOSIT_PMC_ID: " pmc_1AbC234 " }), "pmc_1AbC234")
  assert.equal(depositPaymentMethodConfiguration({}), null)
  assert.equal(depositPaymentMethodConfiguration({ STRIPE_DEPOSIT_PMC_ID: "" }), null)
  assert.equal(depositPaymentMethodConfiguration({ STRIPE_DEPOSIT_PMC_ID: "cards only please" }), null)
  assert.equal(depositPaymentMethodConfiguration({ STRIPE_DEPOSIT_PMC_ID: "pm_123" }), null)
  // Pre on its own test key: only the PRE_ id; a live id there would make every lock fail.
  const live = { STRIPE_DEPOSIT_PMC_ID: "pmc_live1" }
  assert.equal(depositPaymentMethodConfiguration({ ...live, PRE_STRIPE_SECRET_KEY: "sk_test_x" }, true), null)
  assert.equal(depositPaymentMethodConfiguration({ ...live, PRE_STRIPE_SECRET_KEY: "sk_test_x", PRE_STRIPE_DEPOSIT_PMC_ID: "pmc_test1" }, true), "pmc_test1")
  // Pre without a key of its own runs on the live key, so the live configuration is the right one.
  assert.equal(depositPaymentMethodConfiguration(live, true), "pmc_live1")
})

test("lock checkout · a configuration Stripe refuses is recognised, so the lock can still open card-only", () => {
  assert.equal(isPaymentMethodConfigurationError({ type: "StripeInvalidRequestError", param: "payment_method_configuration", message: "No such payment method configuration: 'pmc_x'" }), true)
  assert.equal(isPaymentMethodConfigurationError({ message: "No such payment_method_configuration: 'pmc_x'" }), true)
  assert.equal(isPaymentMethodConfigurationError({ type: "StripeConnectionError", message: "socket hang up" }), false)
  assert.equal(isPaymentMethodConfigurationError({ param: "customer", message: "No such customer" }), false)
  assert.equal(isPaymentMethodConfigurationError(null), false)
})

test("lock terms · the standard sentence, plain enough for a text and clean by the voice check", () => {
  assert.equal(
    LOCK_DEPOSIT_TERMS,
    "A $9.90 deposit locks the date, and it comes off your total. Moving the date is free with at least 48 hours' notice; the deposit isn't refundable if you cancel, and cancelling inside 48 hours adds a $190 fee.",
  )
  assert.ok(LOCK_DEPOSIT_TERMS.endsWith(LOCK_CHANGE_TERMS))
  for (const text of [LOCK_DEPOSIT_TERMS, LOCK_CHECKOUT_MESSAGE]) {
    assert.doesNotMatch(text, /[‒-―‘’“”]/, "no dashes or curly quotes in SMS text")
    assert.deepEqual(voiceHits(text).filter((h) => h.level === "stop"), [], text)
    assert.doesNotMatch(text, /nothing (?:is )?charged/i)
  }
  assert.match(LOCK_CHECKOUT_MESSAGE, /This card stays on file for that fee/)
})

test("lock copy · the link in machine texts and the workbench names the $9.90 and where it goes, and passes the voice check", () => {
  const line = lockLinkLine("https://rhb.link/x")
  assert.equal(line, "You can lock your date here with a $9.90 deposit, which comes off your total: https://rhb.link/x")
  // The workbench quote text: the link line, then the change and cancellation terms, once.
  const quote = quoteSms(computeQuote({ adults: 15, kids: 0, weekdaySpecial: false, travelFee: 0 }), { depositLink: "https://rhb.link/x" })
  assert.ok(quote.endsWith(`\n${line}\n${LOCK_CHANGE_TERMS}`), quote)
  assert.doesNotMatch(quote, /nothing (?:is )?charged|saves a card/i)
  // The workbench's deposit quick reply (code default) carries the standard sentence.
  const reply = DEFAULT_SETTINGS.quick_replies.find((q) => q.id === "deposit")?.body
  assert.equal(reply, `Here's the link to lock in your date: {deposit_link} ${LOCK_DEPOSIT_TERMS}`)
  for (const text of [line, reply ?? "", quote]) assert.deepEqual(voiceHits(text).filter((h) => h.level === "stop"), [], text)
})

// ---- what the webhook writes -------------------------------------------------------------

const intent = (pm: unknown, customer: unknown = "cus_test") =>
  ({ id: "pi_test", object: "payment_intent", customer, payment_method: pm }) as unknown as Stripe.PaymentIntent

test("webhook · the card saved with the deposit is read off the PaymentIntent in the card-on-file shape", () => {
  const card = savedCardFromPaymentIntent(
    intent({ id: "pm_test", object: "payment_method", card: { brand: "visa", last4: "4242", funding: "debit", wallet: null } }),
    "cus_session",
  )
  assert.deepEqual(card, { customerId: "cus_session", paymentMethodId: "pm_test", brand: "visa", last4: "4242", funding: "debit", wallet: undefined })
  // Not expanded: the id is still kept; the customer comes off the intent when the session had none.
  assert.deepEqual(savedCardFromPaymentIntent(intent("pm_bare", { id: "cus_intent" })), {
    customerId: "cus_intent",
    paymentMethodId: "pm_bare",
    brand: undefined,
    last4: undefined,
    funding: "unknown",
    wallet: undefined,
  })
  // A wallet card (configuration not set yet) is named in the ops email.
  const wallet = savedCardFromPaymentIntent(intent({ id: "pm_w", card: { brand: "mastercard", last4: "1111", funding: "credit", wallet: { type: "apple_pay" } } }))
  assert.equal(describeSavedCard(wallet), "MASTERCARD ····1111 · apple_pay")
  assert.equal(describeSavedCard({ customerId: "cus_only" }), "")
})

test("webhook · a paid $9.90 lock: deposit paid, payment intent, and the card in the card-on-file columns", () => {
  const depositCard = { customerId: "cus_test", paymentMethodId: "pm_test", brand: "visa", last4: "4242", funding: "credit" as const }
  const nowIso = "2026-12-02T18:00:00.000Z"
  assert.deepEqual(lockBookingUpdate({ sessionId: "cs_test", paymentIntentId: "pi_test", depositAmount: 9.9, cardOnFile: null, depositCard, nowIso }), {
    deposit_status: "paid",
    status: "confirmed",
    stripe_session_id: "cs_test",
    updated_at: nowIso,
    deposit_amount: 9.9,
    deposit: 10,
    payment_intent_id: "pi_test",
    stripe_customer_id: "cus_test",
    stripe_payment_method_id: "pm_test",
    card_brand: "visa",
    card_last4: "4242",
    card_funding: "credit",
    card_on_file_at: nowIso,
  })
})

test("webhook · a card-on-file lock (session opened before 12/2) is written exactly as before: $0, card kept", () => {
  const cardOnFile = { setupIntentId: "seti_test", customerId: "cus_old", paymentMethodId: "pm_old", brand: "amex", last4: "0005", funding: "credit" as const }
  const nowIso = "2026-12-02T18:00:00.000Z"
  assert.deepEqual(lockBookingUpdate({ sessionId: "cs_old", depositAmount: 0, cardOnFile, nowIso }), {
    deposit_status: "paid",
    status: "confirmed",
    stripe_session_id: "cs_old",
    updated_at: nowIso,
    deposit_amount: 0,
    deposit: 0,
    stripe_customer_id: "cus_old",
    stripe_payment_method_id: "pm_old",
    card_brand: "amex",
    card_last4: "0005",
    card_funding: "credit",
    card_on_file_at: nowIso,
  })
})

// ---- what the order system is told ---------------------------------------------------------

const session = (over: Partial<Stripe.Checkout.Session>) =>
  ({
    id: "cs_test_lock",
    object: "checkout.session",
    created: 1764698400,
    livemode: false,
    mode: "payment",
    amount_total: 990,
    client_reference_id: null,
    customer_details: { email: "host@example.com", name: "Test Host", phone: null },
    customer_email: null,
    metadata: { ...META, event_date: "2026-12-12", event_time: "18:00", deposit_policy: LOCK_DEPOSIT_POLICY },
    ...over,
  }) as unknown as Stripe.Checkout.Session
const booking = {
  id: "bb576c00-721d-45fe-8519-0f78d3455cf8",
  full_name: "Test Host",
  email: "host@example.com",
  phone: "+15555550100",
  event_date: "2026-12-12",
  event_time: "18:00",
  address: "12 Test Way, Irvine, CA 92602",
  guest_adults: 15,
  guest_kids: 0,
  total_cost: 1050,
  travel_fee: 0,
  special_requests: null,
  deposit_amount: 9.9,
}

test("CRM · a $9.90 lock is a paid deposit of 990 on the PaymentIntent, and the order keeps the card", () => {
  const savedCard = { customerId: "cus_test", paymentMethodId: "pm_test", brand: "visa", last4: "4242", funding: "debit" as const, wallet: "apple_pay" }
  const built = buildDepositPaidEventEnvelope({ stripeEventId: "evt_lock", session: session({}), booking, paymentIntentId: "pi_test", depositAmount: 9.9, savedCard })
  assert.ok(built.ok)
  const { payment, order } = built.envelope
  // The invoice app writes this to the ledger as a deposit: deposit_paid_total_cents 990, order paid_verified.
  assert.deepEqual(
    { type: payment.type, status: payment.status, amount_cents: payment.amount_cents, external_payment_id: payment.external_payment_id, transaction_ref: payment.transaction_ref },
    { type: "deposit", status: "paid", amount_cents: 990, external_payment_id: "pi_test", transaction_ref: "pi_test" },
  )
  // The card lands where the card-on-file lock put it (orders.stripe_customer_id, stripe_payment_method_id, card_*).
  assert.deepEqual(order.card_on_file, { stripe_customer_id: "cus_test", stripe_payment_method_id: "pm_test", brand: "visa", last4: "4242", funding: "debit" })
  assert.equal(order.notes, "Deposit paid via Stripe Checkout on website; the card is saved for later charges.")
})

test("CRM · an old card-on-file lock is unchanged: card_on_file, $0, the SetupIntent as the payment id", () => {
  const cardOnFile = { setupIntentId: "seti_old", customerId: "cus_old", paymentMethodId: "pm_old", brand: "visa", last4: "4242", funding: "credit" as const }
  const built = buildDepositPaidEventEnvelope({ stripeEventId: "evt_old", session: session({ mode: "setup", amount_total: 0 }), booking: { ...booking, deposit_amount: 0 }, depositAmount: 0, cardOnFile })
  assert.ok(built.ok)
  const { payment, order } = built.envelope
  assert.deepEqual({ type: payment.type, amount_cents: payment.amount_cents, external_payment_id: payment.external_payment_id }, { type: "card_on_file", amount_cents: 0, external_payment_id: "seti_old" })
  assert.deepEqual(order.card_on_file, { stripe_customer_id: "cus_old", stripe_payment_method_id: "pm_old", brand: "visa", last4: "4242", funding: "credit" })
  assert.equal(order.notes, "Date locked with a card on file (nothing charged) via Stripe Checkout on website.")
})

// ---- the balance -------------------------------------------------------------------------

test("balance · the $9.90 comes off the total: what is left after the party is total - $9.90", () => {
  assert.equal(restAfterDeposit(1050), 1040.1)
  assert.equal(restAfterDeposit(838.5), 828.6)
  assert.equal(restAfterDeposit(5), 0)
  assert.equal(restAfterDeposit(Number.NaN), 0)
  // The ledger rule the order's columns follow: quoted $1,050.00, the $9.90 deposit paid.
  const quoted = 105000
  const paidDeposit = { type: "deposit", status: "paid", amount_cents: LOCK_DEPOSIT_CENTS, refunded_amount_cents: null }
  assert.deepEqual(ledgerProjection([paidDeposit], quoted), { depositCents: 990, nonDepositCents: 0, paidCents: 990, refundCents: 0, balanceDueCents: 104010 })
  // After the party the rest is paid by card: nothing left.
  const final = { type: "final", status: "paid", amount_cents: 104010, refunded_amount_cents: null }
  assert.equal(ledgerProjection([paidDeposit, final], quoted).balanceDueCents, 0)
  // A declined attempt counts for nothing; a deposit refunded as a favour puts the $9.90 back on the bill.
  const failed = { type: "final", status: "failed", amount_cents: 104010, refunded_amount_cents: null }
  assert.equal(ledgerProjection([paidDeposit, failed], quoted).balanceDueCents, 104010)
  const refunded = { ...paidDeposit, status: "refunded", refunded_amount_cents: LOCK_DEPOSIT_CENTS }
  assert.deepEqual(ledgerProjection([refunded], quoted), { depositCents: 0, nonDepositCents: 0, paidCents: 0, refundCents: 990, balanceDueCents: 105000 })
  // No quoted total yet: the balance column is left alone.
  assert.equal(ledgerProjection([paidDeposit], null).balanceDueCents, null)
})

// ---- cancellation terms ------------------------------------------------------------------

test("terms · the deposit terms need a paid deposit and a booking made on 12/2 or later (Pacific)", () => {
  assert.equal(cancelTermsOf({ deposit_paid_total_cents: 990, created_at: "2026-12-02T18:00:00Z" }), "lock_deposit")
  // 11:59 PM on 12/1 in Los Angeles is still the old world; one minute later is the new one.
  assert.equal(cancelTermsOf({ deposit_paid_total_cents: 990, created_at: "2026-12-02T07:59:00Z" }), "card_on_file")
  assert.equal(cancelTermsOf({ deposit_paid_total_cents: 990, created_at: "2026-12-02T08:00:00Z" }), "lock_deposit")
  // A card-on-file lock has no deposit, whatever its date (a session opened before the switch, finished after).
  assert.equal(cancelTermsOf({ deposit_paid_total_cents: 0, created_at: "2026-12-03T18:00:00Z" }), "card_on_file")
  // The old $19.90 deposits are from before.
  assert.equal(cancelTermsOf({ deposit_paid_total_cents: 1990, created_at: "2026-09-20T18:00:00Z" }), "card_on_file")
  assert.equal(cancelTermsOf({ deposit_paid_total_cents: 990, created_at: null }), "card_on_file")
  assert.equal(cancelTermsOf({}), "card_on_file")
})

// ---- a decline at the lock -------------------------------------------------------------

test("decline · a failed $9.90 lock payment is known by the marker on its PaymentIntent", () => {
  const event = {
    id: "evt_fail",
    type: "payment_intent.payment_failed",
    data: {
      object: {
        id: "pi_fail",
        object: "payment_intent",
        amount: 990,
        currency: "usd",
        receipt_email: null,
        metadata: { ...META, customer_email: "host@example.com", deposit_policy: LOCK_DEPOSIT_POLICY },
        last_payment_error: { message: "Your card was declined.", code: "card_declined", decline_code: "generic_decline", payment_method: { card: { brand: "visa", last4: "0002" } } },
      },
    },
  } as unknown as Stripe.Event
  const facts = readFailure(event)
  assert.equal(facts?.lockDeposit, true)
  assert.equal(facts?.amountCents, 990)
  assert.equal(facts?.leadId, META.lead_id)
  assert.equal(facts?.email, "host@example.com")
  // A balance payment (no marker) is not a lock.
  const balance = { ...event, data: { object: { ...(event.data.object as object), metadata: { flow: "balance_payment" } } } } as unknown as Stripe.Event
  assert.equal(readFailure(balance)?.lockDeposit, false)
})
