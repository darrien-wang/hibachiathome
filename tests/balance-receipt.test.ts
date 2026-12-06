// /balance/success shows what was actually charged, so a chef's photo of the
// screen says how much the customer paid (owner, 2026-12-05).
//   npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import type Stripe from "stripe"
import {
  BALANCE_SUCCESS_URL,
  cardLabel,
  formatAmount,
  formatPaidAt,
  isCheckoutSessionId,
  receiptFromSession,
} from "../lib/balance-receipt"

function session(over: Record<string, unknown>): Stripe.Checkout.Session {
  return {
    id: "cs_live_a1b2c3d4e5f6g7h8i9j0",
    object: "checkout.session",
    created: 1765000000,
    currency: "usd",
    amount_total: 350000,
    payment_status: "paid",
    metadata: { flow: "balance_payment", order_no: "RH-20261024-4711" },
    payment_intent: {
      id: "pi_1",
      object: "payment_intent",
      latest_charge: {
        id: "ch_1",
        object: "charge",
        created: 1765000123,
        payment_method_details: { type: "card", card: { brand: "visa", last4: "4242" } },
      },
    },
    line_items: {
      object: "list",
      data: [
        {
          id: "li_1",
          object: "item",
          price: {
            id: "price_1",
            object: "price",
            product: {
              id: "prod_1",
              object: "product",
              description: "Party balance + gratuity for your chef · 4% card fee included",
            },
          },
        },
      ],
    },
    ...over,
  } as unknown as Stripe.Checkout.Session
}

test("Stripe is asked to send the session id back", () => {
  assert.ok(BALANCE_SUCCESS_URL.endsWith("/balance/success?session_id={CHECKOUT_SESSION_ID}"))
})

test("only real-looking checkout session ids reach Stripe", () => {
  assert.equal(isCheckoutSessionId("cs_live_a1b2c3d4e5f6g7h8i9j0"), true)
  assert.equal(isCheckoutSessionId("cs_test_a1b2c3d4e5f6g7h8i9j0"), true)
  assert.equal(isCheckoutSessionId("{CHECKOUT_SESSION_ID}"), false)
  assert.equal(isCheckoutSessionId("pi_3abc"), false)
  assert.equal(isCheckoutSessionId("cs_live_../../x"), false)
  assert.equal(isCheckoutSessionId(null), false)
})

test("a paid balance session shows amount, charge time, what for, order and card", () => {
  const r = receiptFromSession(session({}))
  assert.deepEqual(r, {
    status: "paid",
    amountCents: 350000,
    currency: "USD",
    paidAt: 1765000123,
    orderNo: "RH-20261024-4711",
    paidFor: "Party balance + gratuity for your chef",
    card: "Visa ending in 4242",
  })
  assert.equal(formatAmount(350000), "$3,500.00")
})

test("missing charge, product and order still give the amount", () => {
  const r = receiptFromSession(
    session({ payment_intent: "pi_1", line_items: undefined, metadata: { flow: "balance_payment", order_no: "" } }),
  )
  assert.deepEqual(r, {
    status: "paid",
    amountCents: 350000,
    currency: "USD",
    paidAt: 1765000000,
    orderNo: null,
    paidFor: null,
    card: null,
  })
})

test("an unpaid session is not shown as paid", () => {
  assert.deepEqual(receiptFromSession(session({ payment_status: "unpaid" })), { status: "unpaid" })
})

test("a deposit session pasted into the URL gets the plain page", () => {
  assert.equal(receiptFromSession(session({ metadata: { flow: "deposit" } })), null)
})

test("paid time reads in Pacific time", () => {
  // 2026-12-06T03:59:00Z = Dec 5, 7:59 PM PST
  assert.equal(formatPaidAt(Date.UTC(2026, 11, 6, 3, 59) / 1000), "Dec 5, 2026, 7:59 PM PT")
})

test("card labels", () => {
  assert.equal(cardLabel("amex", "1005"), "American Express ending in 1005")
  assert.equal(cardLabel("cartes_bancaires", "1234"), "Cartes Bancaires ending in 1234")
  assert.equal(cardLabel("unknown", "9999"), "Card ending in 9999")
  assert.equal(cardLabel("visa", null), null)
})
