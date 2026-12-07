// 同一场几位师傅时，客人刷卡多付的小费平分（老板 2026-12-06，Kande 12/5 那场：
// 「kande这一场 两个师傅的小费也要均分」）。以前「客人刷卡」把整场的小费
// （净额 − 应收尾款）记在点的那位头上，两位都点就记成两倍。
//
// 分的人和人头平分是同一拨：这单上在岗的主厨，不算帮手（assistant_chef），
// 也不算一口价的人（一口价「人头、桌椅、路费都不算，也不参与平分」）。
// 分不尽的几分钱按派工先后给前面的人，加起来正好等于总数。

export type TipSharer = { id: string; createdAt?: string | null }

/** total（分）平分成 n 份，余下的几分钱给前面的人；n 小于 1 当 1。 */
export function splitCentsEvenly(totalCents: number, n: number): number[] {
  const k = Math.max(1, Math.floor(Number.isFinite(n) ? n : 1))
  const total = Math.max(0, Math.round(Number.isFinite(totalCents) ? totalCents : 0))
  const base = Math.floor(total / k)
  const rem = total - base * k
  return Array.from({ length: k }, (_, i) => base + (i < rem ? 1 : 0))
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
  /** 这位的那份（分） */
  share: (totalCents: number) => number
}

/**
 * 点「客人刷卡」的这位（assignmentId）在这单上分到第几份。
 * sharers = 这单上在岗、不是帮手、不是一口价的主厨。
 * 没有可分的人（比如只派了一位一口价的）：整笔归点的这位，和以前一样。
 */
export function cardShareFor(sharers: TipSharer[], assignmentId: string): CardShare {
  const sorted = orderSharers(sharers)
  if (!sorted.length) return { n: 1, index: 0, share: (t) => splitCentsEvenly(t, 1)[0] }
  const index = sorted.findIndex((s) => s.id === assignmentId)
  return {
    n: sorted.length,
    index,
    share: (t) => (index >= 0 ? splitCentsEvenly(t, sorted.length)[index] : 0),
  }
}
