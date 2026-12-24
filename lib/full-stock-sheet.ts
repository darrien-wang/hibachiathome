import { aggregatePrep, perServing, splitVeg, type PrepGroup, type PrepItem } from "@/lib/prep-bom"
import { zhDate, type CoolerParty } from "@/lib/cooler-sheet"

// 全量备货单（老板 2026-11-27）：「我这里还需要全量汇总 备货单盘点」「不是阿姨的切配，
// 而是当天应该有的所有东西」「避免当天临时少东西」。
// 2026-12-09 起只写 lb 和 each，不再写盒、根、瓶、包和小字折算（见 fullAmount）。
// 和阿姨切配单（lib/cooler-sheet.ts）是两张纸：阿姨那张只管切肉切菜煮饭；这张列勾上的几场
// 一共要用的全部东西——肉海鲜、菜蛋沙拉、前菜面、饭和酱、订单另加的、桌椅装备——对着冰箱
// 和货架一样一样勾。只写要多少，不写库存（老板：「不需要管库存本身，只需要展示需要多少，
// 师傅自己会去减差额」）。数和备货页的合计同一套（aggregatePrep），蔬菜拆成四样各一行。

const SECTIONS: Array<{ group: PrepGroup; title: string }> = [
  { group: "protein", title: "肉和海鲜" },
  { group: "produce", title: "蔬菜、鸡蛋、沙拉" },
  { group: "frozen", title: "前菜和面（冷冻）" },
  { group: "pantry", title: "饭和酱料" },
  { group: "custom", title: "订单另加的" },
  { group: "setup", title: "桌椅和装备" },
]

const r1 = (n: number) => Math.round(n * 10) / 10
const up = (n: number) => Math.max(1, Math.ceil(n - 1e-9))

/**
 * 纸上只用两种单位（老板 2026-12-09「全量备货单不需要统计根和个这种单位了，因为量太大了，现在只需要
 * 一种单位就行 lb」「也不需要盒」「龙虾那种的话需要个数」「可以按照 each」）：
 * - 能称的一律写磅：肉、虾、带子、豆腐、菜、饭、面、沙拉、毛豆、煎饺、酱料黄油油酱油（1 汤匙 = 0.5 oz）。
 * - 一只一只拿的写 each：龙虾尾、鸡蛋、青柠、春卷，还有桌椅装备。
 * 订单另加的（自助餐服务这种）照订单上的单位。
 */
const SHRIMP_PER_LB = 18 // 16/20 规格取中，和 lib/prep-bom.ts 同一个数
const SCALLOPS_PER_LB = 15 // 10/20 规格取中
const GYOZA_OZ = 46.5 / 40 // Tai Pei 46.5oz 袋 ≈ 40 个
const lb = (oz: number) => `${Math.max(0.1, r1(oz / 16))} lb`
const each = (n: number) => `${up(n)} each`

export function fullAmount(it: Pick<PrepItem, "id" | "qty" | "unit" | "group">): string {
  const { id, qty, unit } = it
  if (it.group === "custom") return `${r1(qty)} ${unit}`
  if (id === "lobster_tail") return each(qty / 6) // 一只 6 oz
  if (id === "shrimp" && unit === "pcs") return lb((qty / SHRIMP_PER_LB) * 16)
  if (id === "scallops" && unit === "pcs") return lb((qty / SCALLOPS_PER_LB) * 16)
  if (id === "gyoza") return lb(qty * GYOZA_OZ)
  if (id === "salad") return lb(qty) // oz（2026-12-11 起；之前的「份」也是 1 oz）
  if (id === "edamame") return lb(qty * 12) // 1 份 = 1 袋 12 oz
  if (unit === "tbsp") return lb(qty / 2) // 1 汤匙 = 0.5 oz
  if (unit === "oz") return lb(qty)
  return each(qty)
}

/** 够几份（一位大人一份，小孩半份）：拿来和人数对一下。不按人头算的是 null。 */
export function fullServings(it: Pick<PrepItem, "id" | "qty" | "unit" | "group" | "servings">): number | null {
  if (it.group === "custom" || it.group === "setup") return null
  if (it.id === "edamame") return Math.round(it.qty) // 一份 = 一盘（一袋）
  if (it.id === "noodles" && it.servings) return Math.round(it.servings.adult + it.servings.child / 2)
  const per = perServing(it.id, it.unit)
  return per ? Math.round(it.qty / per) : null
}

/**
 * 西葫芦和西兰花按时价互换（老板 2026-12-24「这两个可以自由调整，根据时价，哪个便宜哪个多买点」「总量差不多就行」）：
 * 两样各一行照常列，下面加一句合计。只有一样时不写。
 */
const SWAP_IDS = ["zucchini", "broccoli"]
export function swapNote(items: PrepItem[]): string | null {
  const two = items.filter((i) => SWAP_IDS.includes(i.id))
  if (two.length < 2) return null
  return `西葫芦和西兰花可以互换：看当天价钱，哪个便宜多买哪个，两样加起来差不多 ${lb(two.reduce((n, i) => n + i.qty, 0))} 就行`
}

/** 勾上的几场合在一起的全部用料，按纸上的分区排好。 */
export function fullLines(parties: CoolerParty[]): Array<{ title: string; items: PrepItem[] }> {
  const all = aggregatePrep(parties.flatMap((p) => p.items ?? [])).flatMap((i) => (i.id === "mixed_vege" ? splitVeg(i) : [i]))
  return SECTIONS.map((s) => ({ title: s.title, items: all.filter((i) => i.group === s.group && i.qty > 0) })).filter((s) => s.items.length)
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string)

/** 几天合成一张时标题怎么写（老板 2026-12-24「一次生成两天的」「多天 不只是第二天」）：一天就是那天，几天写头尾和天数。 */
export function fullStockDays(ymd: string | string[]): string {
  const list = [...new Set(Array.isArray(ymd) ? ymd : [ymd])].sort()
  if (list.length <= 1) return zhDate(list[0] ?? "")
  return `${zhDate(list[0])} – ${zhDate(list[list.length - 1])}（${list.length} 天）`
}

export function fullStockSheetHtml(ymd: string | string[], parties: CoolerParty[], who?: string | null): string {
  const days = fullStockDays(ymd)
  const adults = parties.reduce((n, p) => n + p.adults, 0)
  const kids = parties.reduce((n, p) => n + p.kids, 0)
  const unknown = parties.filter((p) => !p.menuKnown)
  const body = fullLines(parties)
    .map(
      (s) =>
        `<div class="sec"><h2>${esc(s.title)}</h2><table>${s.items
          .map((i) => `<tr><td class="box"><span></span></td><td class="name">${esc(i.label)}${i.group === "custom" && i.alt ? `<small>${esc(i.alt)}</small>` : fullServings(i) !== null ? `<small>够 ${fullServings(i)} 份</small>` : ""}</td><td class="amt">${esc(fullAmount(i))}</td></tr>`)
          .join("")}</table>${swapNote(s.items) ? `<div class="swap">${esc(swapNote(s.items) as string)}</div>` : ""}</div>`,
    )
    .join("")
  const title = `全量备货单 ${days}${who ? ` · ${who}` : ""}`
  const page = parties.length
    ? `<section class="page">
<header>
  <div class="meta"><div class="day">全量备货单 · ${esc(days)}</div><div>共 ${parties.length} 场 · ${adults} 位大人${kids ? `、${kids} 位小孩` : ""}${who ? ` · ${esc(who)}` : ""}</div></div>
</header>
<div class="warn">这几场一共要用的全部东西。对着冰箱和货架一样一样看，够了打勾，不够的马上补。</div>
${unknown.length ? `<div class="warn">有 ${unknown.length} 场菜还没定，那几场的肉和海鲜没算进去。</div>` : ""}
${body || `<div class="warn">这几场没有算出要用的东西。</div>`}
<footer>对完一样，打一个勾 ✓<div class="hint">只写要多少，冰箱里有多少自己减。阿姨切配的量另见阿姨那张。</div></footer>
</section>`
    : `<section class="page"><div class="warn">没有勾选的单。</div></section>`
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#fff;color:#000;font-family:"Microsoft YaHei","PingFang SC","Noto Sans SC","Heiti SC",sans-serif;font-size:22px;line-height:1.25}
.bar{padding:14px 20px;background:#f2f2f2;display:flex;gap:14px;align-items:center;font-size:18px}
.bar button{font:inherit;font-size:22px;font-weight:700;padding:10px 26px;border:3px solid #000;background:#000;color:#fff;border-radius:8px;cursor:pointer}
.page{width:720px;margin:0 auto;padding:18px 0 10px}
header{display:flex;gap:18px;align-items:center;border-bottom:4px solid #000;padding-bottom:8px;margin-bottom:2px}
.meta{font-size:22px;font-weight:600}
.meta .day{font-size:32px;font-weight:900}
.warn{margin:8px 0 0;padding:6px 12px;border:4px dashed #000;font-size:21px;font-weight:800}
h2{font-size:22px;font-weight:900;margin:7px 0 0;padding:2px 10px;background:#000;color:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
table{width:100%;border-collapse:collapse}
td{padding:2px 6px;border-bottom:2px solid #999;vertical-align:middle}
td.box{width:44px}
td.box span{display:block;width:28px;height:28px;border:3px solid #000;border-radius:4px}
td.name{font-size:24px;font-weight:800}
td.name small{display:block;font-size:15px;font-weight:500;color:#333;line-height:1.15}
td.amt{font-size:28px;font-weight:900;text-align:right;white-space:nowrap;width:170px}
tr{break-inside:avoid;page-break-inside:avoid}
h2{break-after:avoid;page-break-after:avoid}
.swap{margin:4px 0 0;padding:4px 10px;border:3px dashed #000;font-size:18px;font-weight:700}
footer{margin-top:6px;font-size:18px;font-weight:600;text-align:center}
footer .hint{font-weight:500;margin-top:4px}
@media print{.bar{display:none}.page{padding:0}@page{size:letter;margin:10mm}}
</style></head><body>
<div class="bar"><button onclick="window.print()">打印</button><span>${esc(title)} · ${parties.length} 场</span></div>
${page}
</body></html>`
}
