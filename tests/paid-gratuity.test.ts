// The chef's gratuity on an order is the sum over its paid /pay card payments, not the last one.
// Ethlyn RH-20261023-1733 (2026-11-28) paid in two: $2,600 (bill + $193.25 tip), then $265
// after the balance was 0 (all tip, $257.28 after the 3% fee). The order kept only $257.28.
//   npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { splitCardPayment, type PayTerms } from "../lib/pay-link-math"
import { loadPaidTips, paidGratuityCents, recomputePaidGratuity, sumPaidTips, tipFromMetadata, type PaidTip } from "../lib/paid-gratuity"

const ETHLYN_BILL: PayTerms = { version: "v2", taxDollars: 216.72, taxRate: 0.1025, taxRateSource: "address", cashBalance: 2114.3 }
const SETTLED: PayTerms = { version: "v2", taxDollars: 0, taxRate: 0.1025, taxRateSource: "address", cashBalance: 0 }

test("Ethlyn's two payments split as the order really was: $193.25 then $257.28 of tip", () => {
  const first = splitCardPayment(2600, 2114.3, ETHLYN_BILL)
  assert.equal(first.towardBalanceCents, 211430)
  assert.equal(first.tipCents, 19325)
  const second = splitCardPayment(265, 0, SETTLED)
  assert.equal(second.towardBalanceCents, 0)
  assert.equal(second.tipCents, 25728)
})

test("tipFromMetadata reads chef_gratuity_cents and nothing else", () => {
  assert.equal(tipFromMetadata({ chef_gratuity_cents: "25728" }), 25728)
  assert.equal(tipFromMetadata({ chef_gratuity_cents: 0 }), 0)
  assert.equal(tipFromMetadata({ chef_gratuity_cents: "" }), null)
  assert.equal(tipFromMetadata({ chef_gratuity_cents: "-5" }), null)
  assert.equal(tipFromMetadata({ chef_gratuity_cents: "abc" }), null)
  assert.equal(tipFromMetadata({ base_amount: "100.00" }), null)
  assert.equal(tipFromMetadata(null), null)
})

test("sumPaidTips adds every paid payment, once per session, and skips refunds", () => {
  const rows: PaidTip[] = [
    { sessionId: "cs_1", paymentId: "pi_1", tipCents: 19325 },
    { sessionId: "cs_2", paymentId: "pi_2", tipCents: 25728 },
  ]
  assert.deepEqual(sumPaidTips(rows), { cents: 45053, counted: 2, unknown: [] })
  // the same session's event recorded twice counts once
  assert.equal(sumPaidTips([...rows, { sessionId: "cs_2", paymentId: "pi_2", tipCents: 25728 }]).cents, 45053)
  // a refunded payment's tip is gone
  assert.equal(sumPaidTips(rows, new Set(["pi_2"])).cents, 19325)
  // a session whose tip could not be read is reported, not counted as 0
  assert.deepEqual(sumPaidTips([...rows, { sessionId: "cs_3", paymentId: "pi_3", tipCents: null }]), { cents: 45053, counted: 2, unknown: ["cs_3"] })
})

// A Supabase stand-in for the three reads/writes lib/paid-gratuity.ts makes.
function fakeDb(events: Array<Record<string, unknown>>, payments: Array<{ external_payment_id: string; status: string; provider?: string }> = []) {
  const writes: Array<{ table: string; patch: Record<string, unknown>; id: unknown }> = []
  const client = {
    from(table: string) {
      const filters: Array<[string, unknown]> = []
      let patch: Record<string, unknown> | null = null
      const rows = () => {
        if (table === "order_events") {
          const action = filters.find(([k]) => k === "action")?.[1]
          return events.filter(() => action === "final_payment_confirmed").map((metadata) => ({ metadata }))
        }
        if (table === "payments") {
          return payments.filter((p) => filters.every(([k, v]) => k === "order_id" || (p as Record<string, unknown>)[k] === v || (k === "provider" && (p.provider ?? "stripe") === v)))
        }
        return []
      }
      const chain = {
        select: () => chain,
        update: (p: Record<string, unknown>) => {
          patch = p
          return chain
        },
        eq: (k: string, v: unknown) => {
          filters.push([k, v])
          if (patch && table === "orders" && k === "id") writes.push({ table, patch, id: v })
          return chain
        },
        then: (resolve: (r: { data: unknown; error: null }) => unknown) => resolve({ data: patch ? null : rows(), error: null }),
      }
      return chain
    },
  }
  return { client: client as never, writes }
}

const stripeEvent = (session: string, payment: string, extra: Record<string, unknown> = {}) => ({
  channel: "stripe_link",
  amount_cents: 0,
  checkout_session_id: session,
  external_payment_id: payment,
  ...extra,
})

test("recomputePaidGratuity writes the sum of both of Ethlyn's payments", async () => {
  const db = fakeDb([
    stripeEvent("cs_a", "pi_a", { chef_gratuity_cents: 19325 }),
    stripeEvent("cs_b", "pi_b", { chef_gratuity_cents: 25728 }),
    { channel: "cash", amount_cents: 1000 }, // a hand-entered cash balance is not a /pay tip
  ])
  const r = await recomputePaidGratuity(db.client, "order-1")
  assert.equal(r.wrote, true)
  assert.equal(r.cents, 45053)
  assert.equal(db.writes.length, 1)
  assert.equal(db.writes[0].patch.chosen_gratuity_cents, 45053)
  assert.equal(db.writes[0].id, "order-1")
})

test("payments booked before this fix get their tip from the Stripe session", async () => {
  const db = fakeDb([stripeEvent("cs_old1", "pi_old1"), stripeEvent("cs_old2", "pi_old2")])
  const asked: string[] = []
  const fetchTip = async (id: string) => {
    asked.push(id)
    return id === "cs_old1" ? 19325 : 25728
  }
  const r = await recomputePaidGratuity(db.client, "order-1", fetchTip)
  assert.deepEqual(asked, ["cs_old1", "cs_old2"])
  assert.equal(r.cents, 45053)
  assert.equal(db.writes[0].patch.chosen_gratuity_cents, 45053)
})

test("a workbench pay link (no tip on the session) counts as no tip, and a tip it cannot read stops the write", async () => {
  const link = fakeDb([stripeEvent("cs_link", "pi_link", { chef_gratuity_cents: null }), stripeEvent("cs_pay", "pi_pay", { chef_gratuity_cents: 1500 })])
  const a = await recomputePaidGratuity(link.client, "order-2")
  assert.equal(a.cents, 1500)
  assert.equal(a.wrote, true)

  const noRead = fakeDb([stripeEvent("cs_x", "pi_x", { chef_gratuity_cents: 1500 }), stripeEvent("cs_y", "pi_y")])
  const b = await recomputePaidGratuity(noRead.client, "order-3", async () => null)
  assert.equal(b.wrote, false)
  assert.deepEqual(b.unknown, ["cs_y"])
  assert.equal(noRead.writes.length, 0)

  const none = fakeDb([])
  const c = await recomputePaidGratuity(none.client, "order-4")
  assert.equal(c.wrote, false)
})

test("a refunded payment's tip is left out, and paidGratuityCents is what the next /pay session adds to", async () => {
  const db = fakeDb(
    [stripeEvent("cs_a", "pi_a", { chef_gratuity_cents: 19325 }), stripeEvent("cs_b", "pi_b", { chef_gratuity_cents: 25728 })],
    [{ external_payment_id: "pi_b", status: "refunded" }],
  )
  const { refunded } = await loadPaidTips(db.client, "order-1")
  assert.deepEqual([...refunded], ["pi_b"])
  assert.equal(await paidGratuityCents(db.client, "order-1"), 19325)
})
