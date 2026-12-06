import type { Metadata } from "next"
import Link from "next/link"
import { CheckCircle2, CircleAlert } from "lucide-react"
import { phone, smsHref } from "@/config/site"
import { getStripeServerClient } from "@/lib/stripe-server"
import {
  RECEIPT_EXPAND,
  formatAmount,
  formatPaidAt,
  isCheckoutSessionId,
  receiptFromSession,
  type BalanceReceipt,
} from "@/lib/balance-receipt"

// Balance links used to land on /deposit/success, which fires deposit tracking
// and tells the customer their deposit is in — for someone who just paid the
// rest of their bill, both are wrong. This page says the true thing and
// deliberately tracks nothing: the payment is already recorded server-side by
// the Stripe webhook, and there is no ad conversion to fire on a final balance.
//
// Stripe sends the customer back with ?session_id=… (lib/balance-receipt.ts),
// and the page shows the amount actually charged, when, and for which order:
// chefs photograph this screen as proof of payment (owner, 2026-12-05). It no
// longer says "paid in full" — a part payment lands here too, and the photo
// must not tell the chef there is nothing left to collect. Links minted before
// that change come back without the id and get the same page minus the amount.
export const metadata: Metadata = {
  title: "Payment Received | Real Hibachi",
  description: "Your balance payment went through.",
  robots: { index: false, follow: false },
}

export const dynamic = "force-dynamic"

type Props = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}

async function loadReceipt(sessionId: string | null): Promise<BalanceReceipt | null> {
  if (!isCheckoutSessionId(sessionId)) return null
  try {
    const session = await getStripeServerClient().checkout.sessions.retrieve(sessionId, { expand: RECEIPT_EXPAND })
    return receiptFromSession(session)
  } catch (error) {
    console.warn("[balance/success] could not load the checkout session", error)
    return null
  }
}

function TextUs({ lead }: { lead: string }) {
  return (
    <p className="text-sm text-gray-500">
      {lead}{" "}
      <a href={smsHref()} className="font-medium text-gray-800 underline underline-offset-2">
        {phone.sms.dashed}
      </a>
      .
    </p>
  )
}

export default async function BalanceSuccessPage({ searchParams }: Props) {
  const params = (await searchParams) ?? {}
  const raw = params.session_id
  const sessionId = typeof raw === "string" ? raw : Array.isArray(raw) ? (raw[0] ?? null) : null
  const receipt = await loadReceipt(sessionId)

  if (receipt?.status === "unpaid") {
    return (
      <div className="mx-auto flex min-h-[60vh] max-w-lg flex-col items-center justify-center gap-5 px-6 py-16 text-center">
        <CircleAlert className="h-14 w-14 text-amber-500" aria-hidden />
        <h1 className="text-2xl font-semibold text-gray-900">This payment didn&apos;t go through</h1>
        <p className="text-gray-600">No charge was made on this checkout.</p>
        <TextUs lead="Need a hand? Text us at" />
      </div>
    )
  }

  return (
    <div className="mx-auto flex min-h-[60vh] max-w-lg flex-col items-center justify-center gap-5 px-6 py-16 text-center">
      <CheckCircle2 className="h-14 w-14 text-emerald-500" aria-hidden />
      <h1 className="text-2xl font-semibold text-gray-900">Payment received</h1>

      {receipt?.status === "paid" ? (
        <div className="w-full rounded-2xl border border-emerald-200 bg-emerald-50 px-6 py-5">
          <p className="text-sm font-medium uppercase tracking-wide text-emerald-700">Amount paid</p>
          <p className="mt-1 text-4xl font-bold tabular-nums text-gray-900" data-testid="amount-paid">
            {formatAmount(receipt.amountCents, receipt.currency)}
          </p>
          <dl className="mt-4 space-y-1.5 text-left text-sm text-gray-700">
            <div className="flex justify-between gap-4">
              <dt className="text-gray-500">Paid</dt>
              <dd className="text-right font-medium">{formatPaidAt(receipt.paidAt)}</dd>
            </div>
            {receipt.paidFor ? (
              <div className="flex justify-between gap-4">
                <dt className="text-gray-500">For</dt>
                <dd className="text-right font-medium">{receipt.paidFor}</dd>
              </div>
            ) : null}
            {receipt.orderNo ? (
              <div className="flex justify-between gap-4">
                <dt className="text-gray-500">Order</dt>
                <dd className="text-right font-medium">{receipt.orderNo}</dd>
              </div>
            ) : null}
            {receipt.card ? (
              <div className="flex justify-between gap-4">
                <dt className="text-gray-500">Card</dt>
                <dd className="text-right font-medium">{receipt.card}</dd>
              </div>
            ) : null}
          </dl>
        </div>
      ) : null}

      <p className="text-gray-600">Thank you! Your card receipt is on its way by email.</p>
      <TextUs lead="Questions? Text us at" />
      <Link href="/" className="text-sm text-gray-500 underline underline-offset-2 hover:text-gray-700">
        Back to the homepage
      </Link>
    </div>
  )
}
