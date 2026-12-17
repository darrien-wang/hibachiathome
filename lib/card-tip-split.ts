// 同一场几位师傅时，客人刷卡多付的小费平分（老板 2026-12-06，Kande 12/5 那场：
// 「kande这一场 两个师傅的小费也要均分」）。以前「客人刷卡」把整场的小费
// （净额 − 应收尾款）记在点的那位头上，两位都点就记成两倍。
//
// 分的人和人头平分是同一拨：这单上在岗的主厨，不算帮手（assistant_chef），
// 也不算一口价的人（一口价「人头、桌椅、路费都不算，也不参与平分」）。
// 分不尽的几分钱按派工先后给前面的人，加起来正好等于总数。
//
// 派工上记了和平分不一样的人头（lib/guest-share.ts，老板 2026-12-15 Steven / Sisi 26 / 15：
// 「小费之后分也按照这个人头比来分」）：按人头比拆，零头给小数部分大的，加起来也正好等于总数。

export type TipSharer = { id: string; createdAt?: string | null }

/** total（分）平分成 n 份，余下的几分钱给前面的人；n 小于 1 当 1。 */
export function splitCentsEvenly(totalCents: number, n: number): number[] {
  const k = Math.max(1, Math.floor(Number.isFinite(n) ? n : 1))
  const total = Math.max(0, Math.round(Number.isFinite(totalCents) ? totalCents : 0))
  const base = Math.floor(total / k)
  const rem = total - base * k
  return Array.from({ length: k }, (_, i) => base + (i < rem ? 1 : 0))
}

/**
 * total（分）按 weights 的比例拆（最大余数法）：每份先取整，余下的几分钱给小数部分大的，
 * 一样大给前面的；加起来正好是 total。weights 全是 0 时平分。
 */
export function splitCentsByWeights(totalCents: number, weights: number[]): number[] {
  if (!weights.length) return []
  const total = Math.max(0, Math.round(Number.isFinite(totalCents) ? totalCents : 0))
  const w = weights.map((x) => (Number.isFinite(x) && x > 0 ? Math.round(x) : 0))
  const sum = w.reduce((a, b) => a + b, 0)
  if (sum <= 0) return splitCentsEvenly(total, w.length)
  // 整数算，不走小数：total × w 除以 sum 的商和余数。
  const out = w.map((x) => Math.floor((total * x) / sum))
  const rems = w.map((x) => (total * x) % sum)
  let rest = total - out.reduce((a, b) => a + b, 0)
  const order = rems.map((r, i) => ({ r, i })).sort((a, b) => b.r - a.r || a.i - b.i)
  for (const o of order) {
    if (rest <= 0) break
    out[o.i] += 1
    rest -= 1
  }
  return out
}

/** 派工先后：createdAt 早的在前，一样的按 id。 */
export function orderSharers(sharers: TipSharer[]): TipSharer[] {
  return [...sharers].sort(
    (a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")) || a.id.localeCompare(b.id),
  )
}

export type CardShare = {
  /** 分几份（没人可分时是 1，整笔归点的这位） */
  n: number
  /** 点的这位在分的人里排第几；-1 = 不参与分（帮手、一口价） */
  index: number
  /** 按人头比拆时，每位的人头（派工先后，和 index 同一个次序）；平分时是 null。 */
  units: number[] | null
  /** 这位的那份（分） */
  share: (totalCents: number) => number
}

/**
 * 点「客人刷卡」的这位（assignmentId）在这单上分到第几份。
 * sharers = 这单上在岗、不是帮手、不是一口价的主厨。
 * unitsById = 按人头比拆时每位（派工 id）的人头（lib/guest-share.ts shareUnits）；不给或 null = 平分。
 * 没有可分的人（比如只派了一位一口价的）：整笔归点的这位，和以前一样。
 */
export function cardShareFor(sharers: TipSharer[], assignmentId: string, unitsById?: Map<string, number> | null): CardShare {
  const sorted = orderSharers(sharers)
  if (!sorted.length) return { n: 1, index: 0, units: null, share: (t) => splitCentsEvenly(t, 1)[0] }
  const index = sorted.findIndex((s) => s.id === assignmentId)
  const units = unitsById && sorted.length > 1 ? sorted.map((s) => unitsById.get(s.id) ?? 0) : null
  return {
    n: sorted.length,
    index,
    units,
    share: (t) => (index < 0 ? 0 : units ? splitCentsByWeights(t, units)[index] : splitCentsEvenly(t, sorted.length)[index]),
  }
}
