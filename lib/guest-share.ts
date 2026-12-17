// 同一场几位主厨按人头拆（老板 2026-12-15：Steven / Sisi 那台「sisi 算15的人头和steven搭」，
// 「小费之后分也按照这个人头比来分」，「只有这一台暂时是这样」；12-16「结算按照26和15来算」）。
//
// 派工上的 guest_share（整数人头）以前只是存档：份额、拖单板、桌椅、卡上小费都按人数平分。
// 现在只要有一位的 guest_share 和平分数不一样（老板定了这样拆），整场就按 guest_share 的比例拆，
// 没填的那位按平分数算。都没填、或者填的就是平分数（结算时冻结的那个数）：照旧平分。
// 一口价的人不在 members 里（和平分时一样，不参与分）。

export type ShareMember = { id: string; guestShare?: number | null }

/** 平分数：和结算时冻结 guest_share、派工默认的是同一个（chefs route shiftOf）。 */
export const evenShareOf = (guests: number, n: number) => Math.round(guests / Math.max(1, n))

/**
 * 每位分几个人头（整数，按 members 的顺序）。返回 null = 平分。
 * guests = 这单的真实人数（大人 + 小孩），和 guest_share 同一个口径。
 */
export function shareUnits(members: ShareMember[], guests: number): number[] | null {
  if (members.length < 2) return null
  const even = evenShareOf(guests, members.length)
  const own = members.map((m) => {
    const v = m.guestShare == null ? NaN : Number(m.guestShare)
    return Number.isFinite(v) ? Math.max(0, Math.round(v)) : null
  })
  if (!own.some((v) => v != null && v !== even)) return null
  const units = own.map((v) => v ?? even)
  return units.some((v) => v > 0) ? units : null
}

/** 每位占几成（加起来是 1，按 members 的顺序）。返回 null = 平分。 */
export function shareFractions(members: ShareMember[], guests: number): number[] | null {
  const units = shareUnits(members, guests)
  if (!units) return null
  const total = units.reduce((s, v) => s + v, 0)
  return units.map((v) => v / total)
}

/** "Steven 26 / Sisi 15"：页面上说明这场怎么拆的；平分时是 null。 */
export function shareSplitText(members: Array<ShareMember & { name: string }>, guests: number): string | null {
  const units = shareUnits(members, guests)
  return units ? members.map((m, i) => `${m.name} ${units[i]}`).join(" / ") : null
}
