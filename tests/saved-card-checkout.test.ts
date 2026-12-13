// Layer-1 self-test: every card payment saves the card (owner 2026-12-12, 「以后只要卡付 就得能够再次扣款」).
// The balance checkouts (/pay, the chef sheet's pay link, the workbench pay link) save the card on a Stripe
// Customer, cards only, with one sentence above Pay; the webhook writes the saved card to the order.
// Nothing here reaches Stripe or the database: the Stripe and Supabase clients are fakes.
//   npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import type Stripe from "stripe"
import type { SupabaseClient } from "@supabase/supabase-js"
import {
  SAVED_CARD_CHECKOUT_MESSAGE,
  balancePaymentMethodConfiguration,
  createSavedCardCheckout,
  isCustomerError,
  orderCardUpdate,
  reusableCustomerId,
  saveBalanceCardToOrder,
  withSavedCard,
} from "../lib/saved-card-checkout"
import { DEPOSIT_PMC_ENV } from "../lib/lock-deposit"
import { voiceHits } from "../lib/voice-check"

const base = (): Stripe.Checkout.SessionCreateParams => ({
  mode: "payment",
  payment_method_types: ["card"],
  success_url: "https://www.realhibachi.com/balance/success",
  cancel_url: "https://www.realhibachi.com/pay?o=x",
  line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: 55620, product_data: { name: "Real Hibachi Chef Gratuity" } } }],
  metadata: { flow: "balance_payment", order_id: "o1", chef_gratuity_cents: "54000" },
})

// ---- the checkout ------------------------------------------------------------------------------

test("saved card · no Customer on the order: Stripe makes one at payment, the card is kept off-session, cards only", () => {
  const p = withSavedCard(base(), { paymentMethodConfiguration: "pmc_cards" })
  assert.equal(p.customer, undefined)
  assert.equal(p.customer_creation, "always")
  assert.equal(p.payment_intent_data?.setup_future_usage, "off_session")
  assert.equal(p.payment_method_configuration, "pmc_cards")
  assert.equal(p.payment_method_types, undefined, "Stripe refuses payment_method_types next to a configuration")
  assert.deepEqual(p.wallet_options, { link: { display: "never" } })
  assert.equal((p.custom_text?.submit as { message?: string } | undefined)?.message, SAVED_CARD_CHECKOUT_MESSAGE)
  // What the route built is untouched.
  assert.equal(p.mode, "payment")
  assert.deepEqual(p.metadata, base().metadata)
  assert.deepEqual(p.line_items, base().line_items)
})

test("saved card · the order's Customer (the lock's) is reused; without a configuration it is card-only the old way", () => {
  const p = withSavedCard(base(), { customerId: "cus_ABC123" })
  assert.equal(p.customer, "cus_ABC123")
  assert.equal(p.customer_creation, undefined, "customer and customer_creation cannot go together")
  assert.deepEqual(p.payment_method_types, ["card"])
  assert.equal(p.payment_method_configuration, undefined)
  assert.equal(p.wallet_options, undefined)
  assert.equal(p.payment_intent_data?.setup_future_usage, "off_session")
})

test("saved card · the PaymentIntent says which order it is", () => {
  const p = withSavedCard(base(), {
    paymentIntentMetadata: { flow: "balance_payment", order_id: "o1", order_no: "RH-20261209-3795" },
    paymentIntentDescription: "Real Hibachi chef gratuity — RH-20261209-3795",
  })
  assert.deepEqual(p.payment_intent_data?.metadata, { flow: "balance_payment", order_id: "o1", order_no: "RH-20261209-3795" })
  assert.equal(p.payment_intent_data?.description, "Real Hibachi chef gratuity — RH-20261209-3795")
})

test("saved card · only a real Customer id is reused (a guest's gcus_ is not a Customer)", () => {
  assert.equal(reusableCustomerId("cus_9Xy"), "cus_9Xy")
  assert.equal(reusableCustomerId(" cus_9Xy "), "cus_9Xy")
  assert.equal(reusableCustomerId("gcus_1UkrYJP2KCtWJOC4HhuMQefF"), null)
  assert.equal(reusableCustomerId(""), null)
  assert.equal(reusableCustomerId(null), null)
  assert.equal(reusableCustomerId(42), null)
  const p = withSavedCard(base(), { customerId: "gcus_1UkrYJP2KCtWJOC4HhuMQefF" })
  assert.equal(p.customer, undefined)
  assert.equal(p.customer_creation, "always")
})

test("saved card · the balance checkout uses the lock's configuration, read the same way", () => {
  assert.equal(balancePaymentMethodConfiguration({ [DEPOSIT_PMC_ENV]: "pmc_live1" }), "pmc_live1")
  assert.equal(balancePaymentMethodConfiguration({ [DEPOSIT_PMC_ENV]: "nope" }), null)
  assert.equal(balancePaymentMethodConfiguration({}), null)
})

test("saved card copy · plain ASCII, passes the voice check, says the card stays on file", () => {
  assert.doesNotMatch(SAVED_CARD_CHECKOUT_MESSAGE, /[^\x20-\x7e]/, "ASCII only")
  assert.deepEqual(voiceHits(SAVED_CARD_CHECKOUT_MESSAGE).filter((h) => h.level === "stop"), [])
  assert.match(SAVED_CARD_CHECKOUT_MESSAGE, /^This card stays on file/)
  assert.doesNotMatch(SAVED_CARD_CHECKOUT_MESSAGE, /\bfee\b/i)
})

// ---- opening it when Stripe refuses part of it -------------------------------------------------

type Created = Stripe.Checkout.SessionCreateParams
const fakeStripe = (failures: unknown[]) => {
  const calls: Created[] = []
  return {
    calls,
    checkout: {
      sessions: {
        create: async (params: Created) => {
          calls.push(params)
          const failure = failures.shift()
          if (failure) throw failure
          return { id: "cs_test", url: "https://checkout.stripe.com/c/pay/cs_test" } as Stripe.Checkout.Session
        },
      },
    },
  }
}
const quiet = <T>(run: () => Promise<T>): Promise<T> => {
  const original = console.error
  console.error = () => {}
  return run().finally(() => {
    console.error = original
  })
}

test("saved card · a configuration Stripe refuses falls back to card-only, the card still saved", async () => {
  const stripe = fakeStripe([Object.assign(new Error("No such PaymentMethodConfiguration: 'pmc_gone'"), { param: "payment_method_configuration" })])
  const session = await quiet(() => createSavedCardCheckout(stripe, base(), { paymentMethodConfiguration: "pmc_gone" }, "test"))
  assert.equal(session.id, "cs_test")
  assert.equal(stripe.calls.length, 2)
  assert.equal(stripe.calls[1].payment_method_configuration, undefined)
  assert.deepEqual(stripe.calls[1].payment_method_types, ["card"])
  assert.equal(stripe.calls[1].payment_intent_data?.setup_future_usage, "off_session")
})

test("saved card · a Customer Stripe does not know falls back to one made at payment", async () => {
  const stripe = fakeStripe([Object.assign(new Error("No such customer: 'cus_live'"), { param: "customer" })])
  await quiet(() => createSavedCardCheckout(stripe, base(), { customerId: "cus_live", paymentMethodConfiguration: "pmc_cards" }, "test"))
  assert.equal(stripe.calls.length, 2)
  assert.equal(stripe.calls[1].customer, undefined)
  assert.equal(stripe.calls[1].customer_creation, "always")
  assert.equal(stripe.calls[1].payment_method_configuration, "pmc_cards", "only what Stripe refused is given up")
})

test("saved card · both refused: two fallbacks, then it opens; anything else is thrown as before", async () => {
  const both = fakeStripe([
    Object.assign(new Error("bad configuration"), { param: "payment_method_configuration" }),
    Object.assign(new Error("No such customer: 'cus_live'"), { param: "customer" }),
  ])
  await quiet(() => createSavedCardCheckout(both, base(), { customerId: "cus_live", paymentMethodConfiguration: "pmc_x" }, "test"))
  assert.equal(both.calls.length, 3)
  assert.equal(both.calls[2].customer_creation, "always")
  assert.deepEqual(both.calls[2].payment_method_types, ["card"])

  const other = fakeStripe([new Error("Your card was declined")])
  await assert.rejects(() => createSavedCardCheckout(other, base(), { paymentMethodConfiguration: "pmc_x" }, "test"), /declined/)
  assert.equal(other.calls.length, 1)
  assert.equal(isCustomerError({ param: "customer" }), true)
  assert.equal(isCustomerError({ message: "No such customer: 'cus_1'" }), true)
  assert.equal(isCustomerError({ param: "line_items" }), false)
  assert.equal(isCustomerError(null), false)
})

// ---- what the webhook writes to the order -----------------------------------------------------

test("saved card · the order's card columns, the same ones the lock deposit fills", () => {
  const now = "2026-12-12T22:30:00.000Z"
  assert.deepEqual(
    orderCardUpdate({ customerId: "cus_1", paymentMethodId: "pm_1", brand: "amex", last4: "2000", funding: "credit" }, now),
    {
      stripe_customer_id: "cus_1",
      stripe_payment_method_id: "pm_1",
      card_brand: "amex",
      card_last4: "2000",
      card_funding: "credit",
      card_on_file_at: now,
    },
  )
  assert.equal(orderCardUpdate({ paymentMethodId: "pm_1" }, now), null, "no Customer: nothing to charge later")
  assert.equal(orderCardUpdate({ customerId: "cus_1" }, now), null)
  assert.equal(orderCardUpdate(null, now), null)
})

const intentWith = (pm: unknown, customer: unknown = "cus_1") =>
  ({ id: "pi_1", object: "payment_intent", customer, payment_method: pm }) as unknown as Stripe.PaymentIntent
const fakeDb = () => {
  const updates: Array<{ table: string; values: Record<string, unknown>; id: unknown }> = []
  const client = {
    from: (table: string) => ({
      update: (values: Record<string, unknown>) => ({
        eq: async (_col: string, id: unknown) => {
          updates.push({ table, values, id })
          return { error: null }
        },
      }),
    }),
  }
  return { updates, client: client as unknown as SupabaseClient }
}

test("saved card · a completed balance checkout writes its saved card to the order", async () => {
  const db = fakeDb()
  const pm = { id: "pm_9", object: "payment_method", customer: "cus_9", card: { brand: "visa", last4: "4242", funding: "debit" } }
  const result = await saveBalanceCardToOrder({
    stripe: { paymentIntents: { retrieve: async () => intentWith(pm, "cus_9") } },
    supabase: db.client,
    orderId: "o1",
    paymentIntentId: "pi_1",
    sessionCustomer: "cus_9",
    nowIso: "2026-12-12T22:30:00.000Z",
  })
  assert.equal(result.saved, true)
  assert.equal(db.updates.length, 1)
  assert.equal(db.updates[0].table, "orders")
  assert.equal(db.updates[0].id, "o1")
  assert.equal(db.updates[0].values.stripe_customer_id, "cus_9")
  assert.equal(db.updates[0].values.stripe_payment_method_id, "pm_9")
  assert.equal(db.updates[0].values.card_last4, "4242")
  assert.equal(db.updates[0].values.card_funding, "debit")
})

test("saved card · a payment whose card was not saved (before this change, a guest) leaves the order alone", async () => {
  const db = fakeDb()
  const guestPm = { id: "pm_1UkrX3", object: "payment_method", customer: null, card: { brand: "amex", last4: "2000", funding: "credit" } }
  const result = await saveBalanceCardToOrder({
    stripe: { paymentIntents: { retrieve: async () => intentWith(guestPm, null) } },
    supabase: db.client,
    orderId: "o1",
    paymentIntentId: "pi_1",
    sessionCustomer: null,
  })
  assert.deepEqual(result, { saved: false, reason: "card_not_saved" })
  assert.equal(db.updates.length, 0)

  const failing = await saveBalanceCardToOrder({
    stripe: { paymentIntents: { retrieve: async () => { throw new Error("stripe down") } } },
    supabase: db.client,
    orderId: "o1",
    paymentIntentId: "pi_1",
    sessionCustomer: "cus_1",
  })
  assert.equal(failing.saved, false, "never throws")
  assert.match(failing.reason ?? "", /stripe down/)

  const noIntent = await saveBalanceCardToOrder({ stripe: { paymentIntents: { retrieve: async () => intentWith(null) } }, supabase: db.client, orderId: "o1", paymentIntentId: null, sessionCustomer: null })
  assert.deepEqual(noIntent, { saved: false, reason: "no_payment_intent" })
})
