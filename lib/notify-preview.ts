// 「通知改动」弹窗里那几行（老板 2026-12-24：调排班短信太多，师傅会乱）。现在每位师傅只收一条短信
// （/api/admin/chefs notify_batch），弹窗也按人列：谁新加了哪几单、哪几单不用去。份额页和日历地图共用。
// 浏览器里用，不能 import node 模块。

export type PendingParty = { label: string; add: string[]; remove: string[] }

/** One line per chef, in the order they first come up: "Steven：新加 12/25 4:30 PM Alexandria；不用去 12/25 5:00 PM Karen". */
export function notifyPreviewLines(parties: PendingParty[], nameOf: (id: string) => string): string[] {
  const order: string[] = []
  const by = new Map<string, { add: string[]; off: string[] }>()
  const of = (id: string) => {
    if (!by.has(id)) {
      by.set(id, { add: [], off: [] })
      order.push(id)
    }
    return by.get(id)!
  }
  for (const p of parties) {
    for (const id of p.add) of(id).add.push(p.label)
    for (const id of p.remove) of(id).off.push(p.label)
  }
  return order.map((id) => {
    const c = by.get(id)!
    return `${nameOf(id)}：${[c.add.length ? `新加 ${c.add.join("、")}（带备料单）` : "", c.off.length ? `不用去 ${c.off.join("、")}` : ""].filter(Boolean).join("；")}`
  })
}
