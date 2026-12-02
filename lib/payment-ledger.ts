// The order's money columns, recomputed from its payments ledger after a refund (the Stripe webhook's
// applyRefundToOrder, 2026-09-23). The balance rule is the invoice app's quote snapshot
// (refreshQuoteSnapshot over there), the one that turns a paid lock deposit (owner 2026-12-01) into
// "balance after the party = total - the deposit":
//   paid    = sum of (amount - refunded) over rows that did not fail; deposit and the rest kept apart
//   balance = max(0, quoted - paid)
// Pure, so the webhook and the tests read the same arithmetic.

export type LedgerRow = {
  type: string | null
  status: string | null
  amount_cents: number | null
  refunded_amount_cents: number | null
}

export type LedgerProjection = {
  depositCents: number
  nonDepositCents: number
  paidCents: number
  refundCents: number
  /** null when the order has no quoted total yet: the balance column is then left as it is. */
  balanceDueCents: number | null
}

export function ledgerProjection(rows: LedgerRow[], quotedCents: number | null | undefined): LedgerProjection {
  let depositCents = 0
  let nonDepositCents = 0
  let refundCents = 0
  for (const r of rows) {
    if (r.status === "failed") continue
    const gross = r.amount_cents ?? 0
    const back = r.refunded_amount_cents ?? 0
    refundCents += back
    const net = Math.max(0, gross - back)
    if (r.type === "deposit") depositCents += net
    else nonDepositCents += net
  }
  const paidCents = depositCents + nonDepositCents
  const quoted = typeof quotedCents === "number" && Number.isFinite(quotedCents) ? quotedCents : null
  return {
    depositCents,
    nonDepositCents,
    paidCents,
    refundCents,
    balanceDueCents: quoted === null ? null : Math.max(0, quoted - paidCents),
  }
}
