import type Stripe from "stripe"

// Balance payments (/pay, /pay?o=, the workbench pay link) all land on
// /balance/success. Stripe fills {CHECKOUT_SESSION_ID} in, so the page can show
// what was actually charged: chefs photograph that screen as proof of payment,
// and without the amount on it nobody can tell what the customer paid
// (owner, 2026-12-05).
export const BALANCE_SUCCESS_URL = "https://www.realhibachi.com/balance/success?session_id={CHECKOUT_SESSION_ID}"

const SESSION_ID = /^cs_(live|test)_[A-Za-z0-9]{10,200}$/

export function isCheckoutSessionId(value: string | null | undefined): value is string {
  return typeof value === "string" && SESSION_ID.test(value)
}

/** What the session needs expanded for receiptFromSession to fill every line. */
export const RECEIPT_EXPAND = ["line_items.data.price.product", "payment_intent.latest_charge"]

export type BalanceReceipt =
  | {
      status: "paid"
      amountCents: number
      currency: string
      /** Unix seconds: the charge time when Stripe gives it, else the session's creation. */
      paidAt: number
      orderNo: string | null
      /** The line the customer saw under the price on Stripe's page, without the fee suffix. */
      paidFor: string | null
      card: string | null
    }
  | { status: "unpaid" }

const BRANDS: Record<string, string> = {
  amex: "American Express",
  diners: "Diners Club",
  discover: "Discover",
  jcb: "JCB",
  mastercard: "Mastercard",
  unionpay: "UnionPay",
  visa: "Visa",
}

export function cardLabel(brand: string | null | undefined, last4: string | null | undefined): string | null {
  if (!last4 || !/^\d{4}$/.test(last4)) return null
  const b = (brand ?? "").toLowerCase()
  const name =
    BRANDS[b] ??
    (b && b !== "unknown"
      ? b
          .split("_")
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(" ")
      : "Card")
  return `${name} ending in ${last4}`
}

/**
 * Turns a retrieved Checkout Session into what the success page shows.
 * Returns null for anything that is not a balance payment (a deposit session
 * pasted into the URL, say) so the page falls back to its plain thank-you.
 */
export function receiptFromSession(s: Stripe.Checkout.Session): BalanceReceipt | null {
  if (s.metadata?.flow !== "balance_payment") return null
  if (s.payment_status !== "paid" || typeof s.amount_total !== "number") return { status: "unpaid" }

  const pi = s.payment_intent && typeof s.payment_intent === "object" ? s.payment_intent : null
  const charge = pi?.latest_charge && typeof pi.latest_charge === "object" ? pi.latest_charge : null
  const card = charge?.payment_method_details?.card ?? null

  const product = s.line_items?.data?.[0]?.price?.product
  const description =
    product && typeof product === "object" && !("deleted" in product && product.deleted) ? (product.description ?? "") : ""
  // checkoutDescription() ends with " · 4% card fee included" / " · with sales tax and card processing".
  const paidFor = description.split(" · ")[0].trim() || null

  const orderNo = (s.metadata?.order_no ?? "").trim()

  return {
    status: "paid",
    amountCents: s.amount_total,
    currency: (s.currency ?? "usd").toUpperCase(),
    paidAt: charge?.created ?? s.created,
    orderNo: orderNo || null,
    paidFor,
    card: cardLabel(card?.brand, card?.last4),
  }
}

export function formatAmount(cents: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100)
}

/** "Dec 5, 2026, 7:59 PM PT" */
export function formatPaidAt(unixSeconds: number): string {
  const text = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(unixSeconds * 1000))
  return `${text} PT`
}
