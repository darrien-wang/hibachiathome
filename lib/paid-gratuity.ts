import type { SupabaseClient } from "@supabase/supabase-js"

// 订单上的师傅小费（orders.chosen_gratuity_cents）= 这单每一笔已到账的 /pay 刷卡付款
// 各自拆出来的小费之和。
//
// /pay 每开一次付款（app/api/pay/session），就把这一笔拆出来的小费写进 Checkout Session
// 的 metadata（chef_gratuity_cents）。以前它同时把这一笔的小费直接覆盖到订单上，一单分两笔
// 付就错了：Ethlyn RH-20261023-1733（2026-11-28）先刷 $2,600——付清账单，外加小费 $193.25；
// 尾款归零后又刷 $265，整笔都是小费，扣 3% 后是 $257.28。订单上只剩 $257.28，师傅结算的
// 刷卡查账把它当"客人填的小费"，师傅少拿 $193.25。
//
// 现在：
//   - 到账时（Stripe webhook）把这一笔的小费记进 final_payment_confirmed 事件，再按事件把
//     订单上的数重算成所有到账付款的小费之和（recomputePaidGratuity）。
//   - 开付款页时写"已到账的小费 + 这一笔填的"（paidGratuityCents + 这一笔）。
//   - 这次改之前到账的付款，事件里没记小费，就回 Stripe 查那一笔 Session 的 metadata。
//     工作台后台付款链接（/api/admin/pay-link）开的 Session 没有 chef_gratuity_cents——
//     那是员工定好的金额，不是客人在 /pay 上填的小费，按 0 算。

/** 一笔已到账的 /pay 刷卡付款。tipCents 为 null = 这笔的小费查不到（不当 0 算）。 */
export type PaidTip = { sessionId: string; paymentId: string | null; tipCents: number | null }

/** Session metadata 里的 chef_gratuity_cents。没有这一项、空的、不是非负数都返回 null。 */
export function tipFromMetadata(meta: Record<string, unknown> | null | undefined): number | null {
  const raw = meta?.chef_gratuity_cents
  if (raw === undefined || raw === null || raw === "") return null
  const n = typeof raw === "number" ? raw : Number(String(raw).trim())
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null
}

/**
 * 按 Session 去重后相加（同一笔付款的事件记重了只算一次），退了款的付款不算。
 * 查不到小费的 Session 列在 unknown 里，不当 0——调用方决定写不写。
 */
export function sumPaidTips(
  rows: PaidTip[],
  refundedPaymentIds: ReadonlySet<string> = new Set(),
): { cents: number; counted: number; unknown: string[] } {
  const seen = new Set<string>()
  let cents = 0
  let counted = 0
  const unknown: string[] = []
  for (const r of rows) {
    if (!r.sessionId || seen.has(r.sessionId)) continue
    seen.add(r.sessionId)
    if (r.paymentId && refundedPaymentIds.has(r.paymentId)) continue
    if (r.tipCents === null) {
      unknown.push(r.sessionId)
      continue
    }
    cents += Math.max(0, Math.round(r.tipCents))
    counted += 1
  }
  return { cents, counted, unknown }
}

/**
 * 回 Stripe 查一笔 Session 的小费：返回分；"none" = 这个 Session 没有 chef_gratuity_cents
 * （后台付款链接），按 0 算；null = 查不到（网络、权限）。
 */
export type FetchSessionTip = (sessionId: string) => Promise<number | "none" | null>

/** 这单已到账的 /pay 刷卡付款，每笔的小费，和退了款的付款 id。 */
export async function loadPaidTips(
  supabase: SupabaseClient,
  orderId: string,
  fetchSessionTip?: FetchSessionTip,
): Promise<{ rows: PaidTip[]; refunded: Set<string> }> {
  const { data: events, error } = await supabase
    .from("order_events")
    .select("metadata")
    .eq("order_id", orderId)
    .eq("action", "final_payment_confirmed")
  if (error) throw error
  const rows: PaidTip[] = []
  for (const e of (events ?? []) as Array<{ metadata: Record<string, unknown> | null }>) {
    const m = e.metadata ?? {}
    if (m.channel !== "stripe_link") continue
    const sessionId = typeof m.checkout_session_id === "string" ? m.checkout_session_id : ""
    if (!sessionId) continue
    let tipCents: number | null
    if ("chef_gratuity_cents" in m) {
      // 到账时记下的：null 是那个 Session 本来就没有小费这一项（后台付款链接）。
      tipCents = tipFromMetadata(m) ?? 0
    } else if (fetchSessionTip) {
      const t = await fetchSessionTip(sessionId)
      tipCents = t === "none" ? 0 : t
    } else {
      tipCents = null
    }
    rows.push({ sessionId, paymentId: typeof m.external_payment_id === "string" ? m.external_payment_id : null, tipCents })
  }
  const { data: pays, error: payError } = await supabase
    .from("payments")
    .select("external_payment_id")
    .eq("order_id", orderId)
    .eq("provider", "stripe")
    .eq("status", "refunded")
  if (payError) throw payError
  const refunded = new Set(((pays ?? []) as Array<{ external_payment_id: string | null }>).map((p) => p.external_payment_id).filter((v): v is string => !!v))
  return { rows, refunded }
}

/** 已到账的小费之和（开付款页时用：再加上这一笔填的，才是这笔付了之后的总数）。查不到的按 0。 */
export async function paidGratuityCents(supabase: SupabaseClient, orderId: string, fetchSessionTip?: FetchSessionTip): Promise<number> {
  const { rows, refunded } = await loadPaidTips(supabase, orderId, fetchSessionTip)
  return sumPaidTips(rows, refunded).cents
}

/**
 * 把订单上的小费重算成所有已到账 /pay 付款的小费之和，写回 orders.chosen_gratuity_cents。
 * 有查不到的那一笔就不写（宁可留着旧数也不写一个少了的数），一笔 /pay 付款都没有也不写。
 */
export async function recomputePaidGratuity(
  supabase: SupabaseClient,
  orderId: string,
  fetchSessionTip?: FetchSessionTip,
): Promise<{ cents: number; counted: number; unknown: string[]; wrote: boolean }> {
  const { rows, refunded } = await loadPaidTips(supabase, orderId, fetchSessionTip)
  const sum = sumPaidTips(rows, refunded)
  if (sum.unknown.length || sum.counted === 0) return { ...sum, wrote: false }
  const { error } = await supabase
    .from("orders")
    .update({ chosen_gratuity_cents: sum.cents, chosen_gratuity_at: new Date().toISOString() })
    .eq("id", orderId)
  if (error) throw error
  return { ...sum, wrote: true }
}

/** 用 Stripe 客户端做 FetchSessionTip。 */
export function stripeSessionTipFetcher(stripe: { checkout: { sessions: { retrieve: (id: string) => Promise<{ metadata?: Record<string, unknown> | null }> } } }): FetchSessionTip {
  return async (sessionId) => {
    try {
      const s = await stripe.checkout.sessions.retrieve(sessionId)
      const tip = tipFromMetadata(s.metadata ?? null)
      return tip === null ? "none" : tip
    } catch (err) {
      console.warn("[paid-gratuity] could not read checkout session", sessionId, err)
      return null
    }
  }
}
