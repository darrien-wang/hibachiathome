// 备料采购：把一天的订单折成一张按采购单位的购物清单。
//
// ⚠️ 份量表是 v0-real-hibachi-invoice-generator/lib/pricing.ts 的镜像
// （PROTEIN_PORTIONS / SIDE_PORTIONS / VEGE_* / NOODLE_PORTION / portion
// policy / MISC_*）。厨师备料单和这张采购清单必须说同一套数字：改任何
// 一边的份量，必须同一天改另一边。计算逻辑抄自那边的 calcBom，砍掉了
// 与采购无关的部分（价格、隐藏行规则）。
//
// 采购单位换算（≈）：2026-10-11 起食材统一在 Costco 买（老板定，决策日志 D-1011-01）。
// 包装规格只按老板给的实物数字换，不猜。已经是 Costco 包装的：西冷。
// 其余还是原来两个渠道的规格，等老板给了 Costco 的实际包装再逐样换：餐饮批发
// （油/酱油/米/16-20 虾整箱）和 Walmart 生鲜（鸡胸盘、西葫芦按根、西兰花 32oz 袋、
// 鸡蛋 36 盒、Tai Pei 煎饺春卷、毛豆 12oz）。换算系数是估算，帮助下单，不是精确值。

import { TABLECLOTHS, findTheme, findVariant, type SetupSelection } from "@/config/table-themes"
import { customItemLabel, customItemRowId, customItemsOf, customUnitZh } from "@/lib/custom-items"

export type PrepItem = {
  id: string
  label: string
  qty: number
  unit: string
  /** 换算成采购单位的提示，如 "≈ 7.9 lb" / "≈ 5 根"。 */
  alt?: string
  group: PrepGroup
  /**
   * 装车清单上的图：盘具按主题分箱，光写"餐具套装"师傅装不对箱。有实拍就给
   * 路径，没有就给色块（从外到内 托盘/盘子/餐具），停车场看手机反而更好认。
   */
  art?: { photo?: string; swatch?: { charger: string; plate: string; accent: string } }
  /** 按份点的东西（面）几个人点了：oz 之外老板要看到人数（2026-11-25）。合并几张单时相加。 */
  servings?: { adult: number; child: number }
}
export type PrepGroup = "protein" | "produce" | "frozen" | "pantry" | "custom" | "setup"

export const PREP_GROUP_TITLES: Record<PrepGroup, string> = {
  protein: "蛋白质（按磅买）",
  produce: "生鲜·鸡蛋",
  frozen: "冻品·前菜·面",
  pantry: "调料与大宗（没有就补，不按量算）",
  custom: "订单另加（自定义项，照单备）",
  setup: "桌椅·餐具（装车）",
}

// ---- 镜像份量表（来源见文件头）---------------------------------------

const PROTEIN_PORTIONS: Record<string, { adult: number; child: number; unit: string }> = {
  chicken: { adult: 5, child: 2.5, unit: "oz" },
  steak: { adult: 4.5, child: 2.25, unit: "oz" },
  shrimp: { adult: 5, child: 3, unit: "pcs" },
  salmon: { adult: 4, child: 2, unit: "oz" },
  tofu: { adult: 5, child: 2.5, unit: "oz" },
  // 带子按个数，10/20 规格：每人 5 个、小孩 3 个（老板 2026-12-26「现在换成五个…就是每份」「师傅抓码的时候…有一份的话，那就抓五个」）。
  // 11-28 到 12-26 是每人 6 个（老板 11-28「Scallop的口径，现在是每份要六个 10-20大小的」），更早是每人 4 oz。
  // 小孩那半份照旧 3 个（往上取整，和虾一样）。
  scallops: { adult: 5, child: 3, unit: "pcs" },
  filet_mignon: { adult: 4.5, child: 2.25, unit: "oz" },
  lobster_tail: { adult: 6, child: 3, unit: "oz" },
  // Staff-only upgrade (owner 2026-09-28, +$5 a head incl. kids). Not on the
  // party page - staff put it on the invoice - but the chef still has to shop
  // for it, so it needs a portion here. Mirrors the invoice repo's lib/pricing.ts.
  ribeye: { adult: 4.5, child: 2.25, unit: "oz" },
}
const PROTEIN_LABELS: Record<string, string> = {
  chicken: "Chicken 鸡胸",
  steak: "Steak 牛排",
  shrimp: "Shrimp 虾 (16/20)",
  salmon: "Salmon 三文鱼",
  tofu: "Tofu 豆腐",
  scallops: "Scallops 带子",
  filet_mignon: "Filet Mignon 菲力",
  lobster_tail: "Lobster Tail 龙虾尾",
  ribeye: "Ribeye 肋眼",
}
export const FRIED_RICE = { adult: 8, child: 4 } // oz 熟饭
// 沙拉按重量（老板 2026-12-11：一份 1.2 oz，「备货单统一更新一下」）：每人 1.2 oz，小孩一半。原来记「份」（1 份 = 1 oz），
// 备货、采购、全量单一律写磅。发票仓库 lib/pricing.ts SIDE_PORTIONS 同一天改（份量表两边镜像）。
export const SALAD = { adult: 1.2, child: 0.6 } // oz
// 蔬菜（2026-09-22 用户定）：总量每人 4–5oz 左右（净重）。厨师备料单原来按 4oz，10-11 起和这里同一套；
// 备货、占用一律按 5oz 算（老板 2026-09-30："按 5 oz 算吧"）——宁多勿少。
// 四样怎么分见下面的 VEGE_MIX。
// 2026-10-11 老板：上桌的菜还是每人 5 oz，这里算的是"要买/要取的生菜"——蔬菜要去皮、
// 去头尾，买的得比上桌的多。实测西葫芦 10 个人要 3.3 根（一根 ≈ 11 oz，即每人取
// ≈ 3.6 oz 生的，原来按净重 1.5 oz 算所以一直买少）。西兰花、洋葱、胡萝卜的损耗还
// 没量，先照净重；后勤报回实际用量再逐样加。
// 2026-11-20 老板把净重配比改成 4:4:1:1（西葫芦/西兰花/洋葱/胡萝卜，原来 3:3:3:1）：净重 2 / 2 / 0.5 / 0.5 oz，
// 西葫芦照实测损耗 ×2.4（3.6 生 ÷ 1.5 净）= 4.8 oz 生的，合计毛重 7.8 oz。
const VEGE_OZ = { adult: 7.8, child: 3.9 }
/** 上桌的净重：每人 5 oz（小孩一半）。毛重 × 这个系数 = 切好后的净重。 */
export const VEGE_NET_PER_RAW = 5 / VEGE_OZ.adult
const NOODLE_PORTION = { adult: 4, child: 2 } // oz，熟面（和厨师备料单一致）
// 份量表的 4 oz 是熟面；面吸水，干:熟 ≈ 1:3（重量，老板 2026-09-30）。
// 采购买的是干面（RD 10 lb/箱），所以清单里按干重算：熟面 ÷ 3。
const NOODLE_COOKED_PER_DRY = 3
const PORTION_POLICY = { gyozaPcs: 10, springRollPcs: 10, diyRiceOz: 4 as number | null }
const LEGACY_PORTION_POLICY = { gyozaPcs: 12, springRollPcs: 12, diyRiceOz: null as number | null }
const PORTION_POLICY_CUTOFF_MS = Date.parse("2026-09-02T00:00:00Z")
const MISC_PER_PERSON = [
  { id: "oil", label: "Cooking Oil 油", amount: 1, unit: "tbsp" },
  { id: "garlic_butter", label: "Garlic Butter 蒜香黄油", amount: 1, unit: "tbsp" }, // 2026-09-24 用户定：每人 0.5 oz = 1 tbsp（正本 pricing.ts 已同步）
  { id: "soy_sauce", label: "Soy Sauce 酱油", amount: 1, unit: "tbsp" },
  { id: "ginger_sauce", label: "Yum Yum Sauce", amount: 4, unit: "tbsp" }, // 2026-09-24 用户定：每人 2 oz（16oz 瓶 = 8 人，正本已同步）
  { id: "ginger_dressing", label: "Ginger Dressing 姜汁沙拉酱", amount: 2, unit: "tbsp" }, // 2026-09-24 补：每人 1 oz（16oz 瓶 = 16 人）
  { id: "fried_rice_seasoning", label: "炒饭料（冻青豆胡萝卜）", amount: 0.8, unit: "tbsp" }, // 2026-09-24 用户定：12oz 包 ≈ 30 人，正本已同步
]
const MISC_PER_GROUP = [
  { id: "lime", label: "Lime 青柠", perNGuests: 10, unit: "pcs" }, // 只配海鲜，每 10 人半个（下方特判，2026-10-03 用户定；正本 pricing.ts 同步）
  { id: "eggs", label: "Eggs 鸡蛋（炒饭）", perNGuests: 1, unit: "个" }, // 2026-09-22 用户定：每人 1 个，只许多不许少（正本 pricing.ts 已同步）
]
const GUESTS_PER_TABLE = 4

// ---- 采购单位换算（估算）----------------------------------------------

const OZ_PER = { zucchini: 11, onion: 12 } // 09-22 用实际收据校准：8 根 = 5.7lb、2 个 = 1.6lb（向下取整，买的件数只多不少）
const BAG_OZ = { broccoli: 32, carrots: 32 } // Walmart 袋装；胡萝卜 1 袋 = 2 lb（老板 2026-10-11，原来错记成 12oz）
// 三文鱼现在买分装好的，拆袋后按个数（老板 2026-09-30）：1 个 = 2 份 = 8 oz。
// 原来 Marketside 2 lb 真空袋 = 5 块的口径作废——拆开以后数不清还算几袋。
// 三文鱼（老板 2026-10-16 改在 Costco 买）：Kirkland Fresh Farmed Atlantic Salmon Fillet，
// 整片按重量卖，一盒约 2.57 lb = 41 oz ≈ 10 份（每份 4 oz），自己切份。
const SALMON_PACK_OZ = 41
const SHRIMP_PER_LB = 18 // 16/20 规格取中
const EGGS_PER_BOX = 36
// 西冷（老板 2026-10-12）：Costco 的 Kirkland Signature USDA Choice Top Sirloin（去盖 Cap Off，
// 货号 29192），称重卖。Costco 下单页估重 3.69 lb，实际买回来一盒差不多 3.2 lb（老板当天实测），
// 按实际的算；每盒不一样重。
const FILET_PACK_OZ = 36.8
const STEAK_PACK_OZ = 51 // 3.2 lb（老板 2026-10-12：现在 Costco 买的一盒差不多 3.2 lb；之前记的是 3.7 lb / 59 oz）

/** 宁多勿少（用户 09-22 定）：建议买量 = 需求 × 1.1 再向上取整到采购颗粒度。 */
const BUFFER = 1.1
/** 虾 16/20 规格一袋 32–40 只，采购按 32 算，宁多勿少（老板 2026-10-24；09-24 记的 43 只作废）。 */
const SHRIMP_PER_BAG = 32

function alt(id: string, qty: number, unit: string): string | undefined {
  const r1 = (n: number) => Math.round(n * 10) / 10
  const halfLbUp = (lb: number) => Math.ceil(lb * BUFFER * 2) / 2
  if (unit === "oz" && id in OZ_PER) {
    const need = Math.ceil(qty / OZ_PER[id as keyof typeof OZ_PER])
    return `≈ ${need} ${id === "onion" ? "个" : "根"}，买 ${Math.ceil((qty * BUFFER) / OZ_PER[id as keyof typeof OZ_PER])}`
  }
  if (unit === "oz" && id in BAG_OZ) {
    const bag = BAG_OZ[id as keyof typeof BAG_OZ]
    return `买 ${Math.max(1, Math.ceil((qty * BUFFER) / bag))} 袋（${bag}oz 装）`
  }
  // 毛豆：1 份 = 1 袋（12oz，用户 09-24 定）——客户点几份就带几袋
  // 豆腐 16 oz 盒 ≈ 3 人份（用户 09-24 定，和每人 5 oz 的份量表咀合）
  if (id === "tofu") return `≈ ${Math.ceil(qty / 5)} 人份，买 ${Math.max(1, Math.ceil(qty / 15))} 盒（16oz/盒 ≈ 3 人）`
  // 炒饭料 = 冻青豆胡萝卜，12 oz 包 ≈ 30 人（用户 09-24 定）
  if (id === "fried_rice_seasoning") return `≈ ${Math.round((qty / 2) * 10) / 10} oz，带 ${Math.max(1, Math.ceil(qty / 24))} 包（12oz/包 ≈ 30 人）`
  // 酱料按瓶（用户 09-24 定）：16 oz/瓶；Yum Yum 每人 2 oz = 8 人/瓶，姜汁酱每人 1 oz = 16 人/瓶
  if (id === "ginger_sauce") return `≈ ${Math.round((qty / 2) * 10) / 10} oz，带 ${Math.max(1, Math.ceil(qty / 32))} 瓶（16oz/瓶 ≈ 8 人）`
  if (id === "ginger_dressing") return `≈ ${Math.round((qty / 2) * 10) / 10} oz，带 ${Math.max(1, Math.ceil(qty / 32))} 瓶（16oz/瓶 ≈ 16 人）`
  // 带子按个数买（老板 2026-11-28）：10/20 规格，每人几个跟上面的份量表走（12-26 起每人 5 个、小孩 3 个）。一袋多少个老板没给，不写袋数。
  // （原来 09-24 的口径是每人 4 个 = 4 oz，1 个 ≈ 1 oz。）
  if (id === "scallops") return `${Math.ceil(qty)} 个（10/20 规格，每人 ${PROTEIN_PORTIONS.scallops.adult} 个，小孩 ${PROTEIN_PORTIONS.scallops.child} 个）`
  // 黄油按根带（用户 09-24 定）：1 根 = 8 oz = 16 tbsp 是最小携带单位，1 盒 = 2 根
  if (id === "garlic_butter") return `≈ ${Math.round((qty / 2) * 10) / 10} oz，带 ${Math.max(1, Math.ceil(qty / 16))} 根（8oz/根，1 盒 = 2 根）`
  // 龙虾尾盒装 2 只/盒（用户 09-24 定），每只 ≈ 1 个选龙虾的客人（6 oz）
  if (id === "lobster_tail") return `≈ ${Math.ceil(qty / 6)} 只，买 ${Math.max(1, Math.ceil(Math.ceil((qty * BUFFER) / 6) / 2))} 盒（1 盒 = 2 只）`
  // 菲力盒装 ≈0.6 lb/盒 ≈ 2 人份（用户 09-24 定）
  // 菲力（老板 2026-10-16 在 Costco 买）：Kirkland USDA Choice Tenderloin，一盒约 2.3 lb = 36.8 oz ≈ 8 人份。
  if (id === "filet_mignon") return `≈ ${Math.ceil(qty / 4.5)} 人份，买 ${Math.max(1, Math.ceil((qty * BUFFER) / FILET_PACK_OZ))} 盒（Costco 菲力 ≈2.3lb/盒）`
  // 鸡胸盘平均 4.5 lb/盒（用户 09-24 定），入库按小票实重，买按盒
  if (id === "chicken") return `≈ ${Math.round((qty / 16) * 10) / 10} lb，买 ${Math.max(1, Math.ceil((qty * BUFFER) / 72))} 盒（鸡胸盘 ≈4.5lb/盒）`
  // 西冷按盒：Costco 的大盒按重量算，宁多勿少走 BUFFER。原来 Walmart Family Pack
  // "1 盒 ≈ 4 人"（1.6 lb/盒，用户 09-24 定）是那个包装的经验口径，跟着包装一起作废。
  if (id === "steak") return `≈ ${r1(qty / 16)} lb，买 ${Math.max(1, Math.ceil((qty * BUFFER) / STEAK_PACK_OZ))} 盒（Costco Top Sirloin ≈3.2lb/盒）`
  // 肋眼没有固定包装规格，按重量买（份量同西冷 4.5 oz，宁多勿少走 BUFFER）
  if (id === "ribeye") return `≈ ${r1(qty / 16)} lb，买 ${halfLbUp((qty * BUFFER) / 16)} lb`
  if (id === "edamame") return `1 份 = 1 袋（12oz），带 ${Math.ceil(qty)} 袋`
  // 沙拉按磅（老板 2026-12-11；生鲜采购只写磅、不写袋，12-03 定）：不到 1 lb 也写磅。
  if (id === "salad" && unit === "oz") return `≈ ${Math.max(0.1, r1(qty / 16))} lb，买 ${halfLbUp(qty / 16)} lb`
  if (id === "salmon") return `≈ ${r1(qty / 4)} 份，买 ${Math.max(1, Math.ceil((qty * BUFFER) / SALMON_PACK_OZ))} 盒（Costco 三文鱼整片 ≈2.57lb/盒）`
  if (id === "shrimp") return `买 ${Math.max(1, Math.ceil((qty * BUFFER) / SHRIMP_PER_BAG))} 袋（16/20 规格，1 袋 ≈ 32–40 只，按 ${SHRIMP_PER_BAG} 算）`
  if (id === "eggs") return `带 ${Math.ceil(qty * BUFFER) + 1} 个（combo 装 2 盒一提 = 36 个，要 ${Math.max(1, Math.ceil((qty * BUFFER + 1) / EGGS_PER_BOX))} 提）`
  if (unit === "oz" && qty >= 16) return `≈ ${r1(qty / 16)} lb，买 ${halfLbUp(qty / 16)} lb`
  return undefined
}

/** 面：几个人点了（老板 2026-11-25「除了 oz 也要显示 order 的人数」），后面接换算。 */
function noodleAlt(oz: number, s: { adult: number; child: number }): string {
  const who = `${s.adult + s.child} 人点了${s.child ? `（含小孩 ${s.child}）` : ""}`
  const conv = alt("noodles", oz, "oz")
  return conv ? `${who}；${conv}` : who
}

// ---- 订单数据（orders.invoice_data 的最小形状）------------------------

type QuickItem = { itemId?: string; category?: string; qty?: number; childQty?: number }
type GuestRow = { proteins?: unknown[]; isChild?: boolean; isLittle?: boolean; noodles?: boolean }
type Extra = { id?: string; qty?: number }
export type InvoiceLite = {
  mode?: string
  adultCount?: number
  childCount?: number
  guests?: GuestRow[]
  quickCountItems?: QuickItem[]
  partyExtras?: Extra[]
  contactInfo?: { eventDate?: string }
  /** 饭菜按几个人备（答应多带，老板 2026-11-20）：见下面 prepGuestsOf。 */
  prepGuests?: number
  /** 订单另加的东西（自定义项，老板 2026-11-21）：见 lib/custom-items.ts customItemsOf。 */
  customItems?: unknown
}

/**
 * 答应多带饭菜（老板 2026-11-20）：「多带点炒饭和蔬菜，怕多来人」——订 15 人、按 20 人带。
 * RH-20261119-1164 当天备料单按 15 人算出炒饭 120 oz、蔬菜 75 oz，答应的是 20 人，只能在备注里
 * 手写 160 oz / 100 oz。现在订单上记一个数（invoice_data.prepGuests，desk order set --prep-guests N）：
 * 比订的人数多时，饭、蔬菜、沙拉，还有配它们的鸡蛋和每人份的酱料调料，都按这个人数备，多出来的
 * 按大人算。蛋白照客人点的、青柠照海鲜和订的人数、价格一分不动（送的）。
 * 镜像发票仓库 lib/pricing.ts 的 sanitizePrepGuests / basePrepOf（同一天改）。
 */
export const PREP_GUESTS_MAX = 500
export function prepGuestsOf(inv: InvoiceLite | null | undefined): number | null {
  const n = inv?.prepGuests
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= PREP_GUESTS_MAX ? n : null
}

/** 备料单 / 备货页上的那一行：「备餐按 20 人（订单 15 人）」；没有答应多带就是空串。 */
export function prepForLine(prepFor: { guests: number; booked: number } | null | undefined): string {
  return prepFor ? `备餐按 ${prepFor.guests} 人（订单 ${prepFor.booked} 人）` : ""
}

/**
 * 3–4 岁免费小孩不带蛋白（老板 2026-09-30，11-12 再定「不带」，D-1112-03）：11-13 起的派对，派对页
 * 给他们点了也不算份数，师傅多带炒饭蔬菜。只有明细行分得出谁是 3–4 岁；快速模式照办公室填的数。
 * 镜像发票仓库 lib/pricing.ts 的 littlesGetNoProtein（同一天改）。
 */
export const LITTLES_NO_PROTEIN_FROM = "2026-11-13"
export function littlesGetNoProtein(inv: InvoiceLite | null | undefined): boolean {
  return inv?.mode === "detailed" && String(inv?.contactInfo?.eventDate ?? "").slice(0, 10) >= LITTLES_NO_PROTEIN_FROM
}

export type OrderPrep = {
  adults: number
  kids: number
  /** 饭、蔬菜、沙拉、蛋、酱料按几个人备：平时就是 adults / kids；答应多带的（prepGuests），多出来的人按大人算。 */
  base: { adults: number; kids: number }
  /** 答应多带饭菜（老板 2026-11-20）：备餐按 guests 人，订单 booked 人。没答应就没有这个字段。 */
  prepFor?: { guests: number; booked: number }
  /** 蛋白质选择是否已知（false = 只按人头算了主食蔬菜蛋，蛋白缺口要人工问）。 */
  menuKnown: boolean
  /** 每种蛋白的份数（人份，不是重量），给"按单"一行用。 */
  /** adults / kids: 份数拆开（整桌加点算大人份），备货页每行要写多少份（2026-10-29）。 */
  proteinServings: Array<{ id: string; label: string; servings: number; adults: number; kids: number }>
  items: PrepItem[]
}

const r1 = (n: number) => Math.round(n * 10) / 10

/**
 * 一张订单租了哪些桌椅餐具。装车单、师傅的桌椅钱、客人确认页都用这一个数。
 *   tcPersons / utPersons —— 套餐（tables_chairs / utensils）的人头：有 guests 行就数勾了的
 *     客人，再加 partyExtras 里的整桌行。没有行时，整桌行就是全部；有行时，整桌行只装行
 *     装不下的，比如吃饭客人以外的椅子。镜像发票 setupUnitsOf。
 *   chairsOnly / bareTables —— 单租的椅子、桌子（folding_chairs / folding_tables），按件数，
 *     不从人头推（老板 2026-11-06 D-1106-03「只能要或者不要」）。单租的桌子不带桌布。
 *   linen / whiteCloths —— 单租的桌布（客人自己的桌子用）：黑的 $5、白的 $8，按条。
 *   canopies —— 替客人租的 10×10 帐篷（canopy），$20 一顶，按顶（老板 2026-11-19，合作公司租给我们）。
 *     不进师傅的桌椅钱。
 */
export type SetupCounts = { tcPersons: number; utPersons: number; chairsOnly: number; bareTables: number; linen: number; whiteCloths: number; canopies: number }

export function setupCountsOf(inv: InvoiceLite | null | undefined): SetupCounts {
  const data = inv ?? {}
  const extras = Array.isArray(data.partyExtras) ? data.partyExtras : []
  const lineOf = (id: string) => extras.reduce((sum, e) => (e.id === id ? sum + Math.max(0, e.qty ?? 0) : sum), 0)
  let tcPersons = lineOf("tables_chairs")
  let utPersons = lineOf("utensils")
  const guests = Array.isArray(data.guests) ? data.guests : []
  if (data.mode === "detailed" && guests.length) {
    for (const g of guests as Array<GuestRow & { tablesChairs?: boolean; utensils?: boolean }>) {
      if (g.tablesChairs) tcPersons++
      if (g.utensils) utPersons++
    }
  }
  return {
    tcPersons,
    utPersons,
    chairsOnly: lineOf("folding_chairs"),
    bareTables: lineOf("folding_tables"),
    linen: lineOf("white_linen"),
    whiteCloths: lineOf("white_tablecloth"),
    canopies: lineOf("canopy"),
  }
}

/** 一张订单 → 用料行。人数以发票为准，发票没有就用订单行上的人数兜底。 */
export function orderPrep(
  inv: InvoiceLite | null | undefined,
  createdAt: string | null,
  fallbackAdults: number,
  fallbackKids: number,
  setup?: SetupSelection | null,
): OrderPrep {
  const data = inv ?? {}
  const adults = Number.isFinite(data.adultCount) && (data.adultCount as number) > 0 ? (data.adultCount as number) : fallbackAdults
  const kids = Number.isFinite(data.childCount) ? (data.childCount as number) : fallbackKids
  const total = adults + kids
  // 饭菜按几个人备（prepGuestsOf）：答应的人数比订的多，多出来的按大人算；否则就是订的人数。
  const promised = prepGuestsOf(data)
  const extra = promised !== null && promised > total ? promised - total : 0
  const baseA = adults + extra
  const baseK = kids
  const baseTotal = total + extra
  const items: PrepItem[] = []
  const policy = createdAt && Date.parse(createdAt) < PORTION_POLICY_CUTOFF_MS ? LEGACY_PORTION_POLICY : PORTION_POLICY

  // 蛋白：明细模式数每位客人的选择，快速模式用 quickCountItems。
  const servA: Record<string, number> = {}
  const servK: Record<string, number> = {}
  const guests = Array.isArray(data.guests) ? data.guests : []
  const quick = Array.isArray(data.quickCountItems) ? data.quickCountItems : []
  if (data.mode === "detailed" && guests.length) {
    const noLittle = littlesGetNoProtein(data)
    for (const g of guests) {
      if (noLittle && g.isChild && g.isLittle) continue
      for (const pid of Array.isArray(g.proteins) ? g.proteins : []) {
        if (typeof pid !== "string") continue
        if (g.isChild) servK[pid] = (servK[pid] ?? 0) + 1
        else servA[pid] = (servA[pid] ?? 0) + 1
      }
    }
  } else {
    for (const it of quick) {
      if (it.category !== "protein" || typeof it.itemId !== "string") continue
      servA[it.itemId] = (servA[it.itemId] ?? 0) + (it.qty ?? 0)
      servK[it.itemId] = (servK[it.itemId] ?? 0) + (it.childQty ?? 0)
    }
  }
  // 整桌蛋白加单（planner 的 "Protein sides"，partyExtras 里 id = side_<蛋白>）：
  // 一份 = 一个成人份量，两种模式都并进来。镜像发票仓库 calcBom 的同名规则
  //（v0-real-hibachi-invoice-generator lib/pricing.ts sideProteinIdOf，同天改）。
  for (const e of Array.isArray(data.partyExtras) ? data.partyExtras : []) {
    if (typeof e.id !== "string" || !e.id.startsWith("side_")) continue
    const pid = e.id.slice(5)
    const qty = typeof e.qty === "number" ? e.qty : 0
    if (!PROTEIN_PORTIONS[pid] || qty <= 0) continue
    servA[pid] = (servA[pid] ?? 0) + qty
  }
  const proteinServings: OrderPrep["proteinServings"] = []
  for (const pid of new Set([...Object.keys(servA), ...Object.keys(servK)])) {
    const portion = PROTEIN_PORTIONS[pid]
    const servings = (servA[pid] ?? 0) + (servK[pid] ?? 0)
    if (!portion || servings <= 0) continue
    proteinServings.push({ id: pid, label: PROTEIN_LABELS[pid] ?? pid, servings, adults: servA[pid] ?? 0, kids: servK[pid] ?? 0 })
    const qty = r1((servA[pid] ?? 0) * portion.adult + (servK[pid] ?? 0) * portion.child)
    items.push({ id: pid, label: PROTEIN_LABELS[pid] ?? pid, qty, unit: portion.unit, alt: alt(pid, qty, portion.unit), group: "protein" })
  }
  const menuKnown = proteinServings.length > 0

  // 主食、蔬菜、蛋：纯按人头，菜单没定也能算。答应多带的按备餐人数（baseA / baseK）。
  const rice = r1(baseA * FRIED_RICE.adult + baseK * FRIED_RICE.child)
  if (rice > 0) items.push({ id: "fried_rice", label: "Fried Rice 熟饭", qty: rice, unit: "oz", alt: alt("fried_rice", rice, "oz"), group: "pantry" })
  const salad = r1(baseA * SALAD.adult + baseK * SALAD.child)
  if (salad > 0) items.push({ id: "salad", label: "Salad 沙拉菜", qty: salad, unit: "oz", alt: alt("salad", salad, "oz"), group: "produce" })
  const vege = baseA * VEGE_OZ.adult + baseK * VEGE_OZ.child
  if (vege > 0) {
    items.push({
      id: "mixed_vege",
      label: "蔬菜合计（西葫芦/西兰花/洋葱/胡萝卜）",
      qty: r1(vege),
      unit: "oz",
      alt: vegeAlt(vege),
      group: "produce",
    })
  }
  // 青柠只配海鲜，没海鲜不带；有海鲜每 10 人半个，按半个往上取（2026-10-03 用户定，原来每场 1 个）。
  // 菜单未定的场按有算（宁多勿少，几个青柠而已）。跟着订的人数走：多备的饭菜不带海鲜。
  const LIME_SEAFOOD = new Set(["shrimp", "salmon", "scallops", "lobster_tail"])
  for (const grp of MISC_PER_GROUP) {
    if (grp.id === "lime") {
      const hasSeafood = items.some((i) => i.group === "protein" && LIME_SEAFOOD.has(i.id))
      if (total > 0 && (hasSeafood || !menuKnown)) items.push({ id: "lime", label: grp.label, qty: Math.ceil(total / 10) * 0.5, unit: grp.unit, group: "produce" })
      continue
    }
    // 炒饭的蛋：饭按几个人备，蛋就按几个人带。
    const qty = Math.ceil(baseTotal / grp.perNGuests)
    if (qty > 0) items.push({ id: grp.id, label: grp.label, qty, unit: grp.unit, alt: alt(grp.id, qty, grp.unit), group: "produce" })
  }
  // 酱料调料配饭菜，跟着备餐人数走。
  for (const m of MISC_PER_PERSON) {
    const qty = r1(m.amount * baseTotal)
    if (qty > 0) items.push({ id: m.id, label: m.label, qty, unit: m.unit, group: "pantry" })
  }

  // 面、前菜、DIY 加料、加蛋：跟着 partyExtras / 每位客人的勾选。
  const extras = Array.isArray(data.partyExtras) ? data.partyExtras : []
  let noodleA = 0
  let noodleK = 0
  if (data.mode === "detailed" && guests.length) {
    for (const g of guests) {
      if (!g.noodles) continue
      if (g.isChild) noodleK++
      else noodleA++
    }
  }
  // 员工按整桌记的 noodles_party 行：没有 guests 行时就是全部；有了行还在的话叠加在行上
  //（2026-11-06：派对页提交保留这一行，账单本来就两边都收。镜像发票 calcBom，同天改）。
  const n = extras.find((e) => e.id === "noodles_party")
  if (n?.qty) {
    const a = Math.round(n.qty * (adults / Math.max(1, total)))
    noodleA += a
    noodleK += n.qty - a
  }
  if (noodleA + noodleK > 0) {
    const cooked = noodleA * NOODLE_PORTION.adult + noodleK * NOODLE_PORTION.child
    const oz = r1(cooked / NOODLE_COOKED_PER_DRY)
    const servings = { adult: noodleA, child: noodleK }
    items.push({ id: "noodles", label: "Noodles 面（干面，熟面 ÷ 3）", qty: oz, unit: "oz", alt: noodleAlt(oz, servings), group: "frozen", servings })
  }
  for (const e of extras) {
    const qty = e.qty ?? 0
    if (qty <= 0) continue
    // 送的前菜按人头（2026-10-30，发票 freeAppetizerQty）：盘数可以是 2.6（26 个）。
    if (e.id === "gyoza") items.push({ id: "gyoza", label: "Gyoza 煎饺 (Tai Pei)", qty: Math.round(qty * policy.gyozaPcs), unit: "pcs", group: "frozen" })
    if (e.id === "spring_rolls") items.push({ id: "spring_rolls", label: "Spring Rolls 春卷 (Tai Pei)", qty: Math.round(qty * policy.springRollPcs), unit: "pcs", group: "frozen" })
    if (e.id === "edamame") items.push({ id: "edamame", label: "Edamame 毛豆", qty, unit: "份", group: "frozen" })
    if ((e.id === "diy_rice_shrimp" || e.id === "diy_rice_chicken") && policy.diyRiceOz) {
      const label = e.id === "diy_rice_shrimp" ? "Shrimp（DIY 炒饭）" : "Chicken（DIY 炒饭）"
      items.push({ id: e.id, label, qty: r1(policy.diyRiceOz * qty), unit: "oz", group: "frozen" })
    }
    if (e.id === "extra_egg") items.push({ id: "extra_egg", label: "加蛋（炒饭）", qty, unit: "个", group: "produce" })
  }

  // 桌椅餐具：装车清单。有 guests 行就数勾了的客人，再加 partyExtras 里的整桌行：没有行时
  // 整桌行就是全部；有行时它只装行装不下的——吃饭客人以外的椅子（RH-20261029-8929：28 位
  // 吃饭 + 2 位不吃，30 把椅子，客人自己有桌子）。镜像发票 setupUnitsOf，2026-11-06 同天改。
  // 单租的椅子、桌子（folding_chairs / folding_tables，老板 2026-11-06 D-1106-03「只能要
  // 或者不要」）：按件数，不从人头推。Lawrence 自己有桌子、只租 30 把椅子，套餐只能写
  // "28 位带桌椅"，装车单就成了 7 桌 7 布 28 椅。单租的桌子不带桌布，要布另有布的行。
  // 镜像发票 calcBom（同天改）。
  const { tcPersons, utPersons, chairsOnly, bareTables, linen, whiteCloths, canopies } = setupCountsOf(data)
  const chairs = tcPersons + chairsOnly
  if (tcPersons > 0) {
    const tables = Math.ceil(tcPersons / GUESTS_PER_TABLE)
    const clothName = setup ? (TABLECLOTHS.find((c) => c.id === setup.cloth)?.name ?? "") : ""
    items.push({
      id: "tables",
      label: clothName ? `桌子 + 桌布（${clothName === "Black" ? "黑" : "白"}）` : "桌子 + 桌布",
      qty: tables,
      unit: "张",
      group: "setup",
    })
  }
  if (bareTables > 0) items.push({ id: "tables_bare", label: "桌子（单租，不带桌布）", qty: bareTables, unit: "张", group: "setup" })
  if (chairs > 0) items.push({ id: "chairs", label: "椅子", qty: chairs, unit: "把", group: "setup" })
  // 单租的桌布（客人自己的桌子用）：租桌椅送黑桌布，不租桌椅桌布才收钱，两码事
  //（老板 2026-11-03），所以这些在租的桌子自带的那张之外另算。white_linen 黑的一张
  // $5（11-03 以前的单颜色看订单备注）；white_tablecloth 白的一张 $8，从白桌布那批
  // 里拿。镜像发票仓库 calcBom（2026-11-03 同天改：RH-20261020-4480 的 5 张桌布在
  // 发票上，装车单上没有）。
  if (linen > 0) items.push({ id: "tablecloths", label: "桌布（客人自己的桌子）", qty: linen, unit: "条", group: "setup" })
  if (whiteCloths > 0) items.push({ id: "white_tablecloths", label: "白桌布（客人自己的桌子）", qty: whiteCloths, unit: "条", group: "setup" })
  // 替客人租的 10×10 帐篷（老板 2026-11-19：合作公司 $20 一顶租给我们，客人那天要就替他订）。
  // 在装车清单上，订帐篷的人看得到要几顶。镜像发票 calcBom（同天改）。
  if (canopies > 0) items.push({ id: "canopies", label: "帐篷 10×10（替客人租）", qty: canopies, unit: "顶", group: "setup" })
  if (utPersons > 0) {
    // 客户在 /rentals 选过主题就写具体哪箱，没选过还是笼统一行（存量订单不变）。
    const theme = setup?.pkg === "full" ? findTheme(setup.themeId) : undefined
    const variant = findVariant(theme, setup?.variantId)
    items.push({
      id: "utensils",
      label: variant ? `餐具套装 · ${variant.packLabel}` : "餐具套装",
      qty: utPersons,
      unit: "套",
      group: "setup",
      ...(variant ? { art: { photo: variant.photo?.src, swatch: variant.swatch } } : {}),
    })
  }

  // 订单另加（自定义项，老板 2026-11-21）：一项一行，中文名在前，备注（"生米每份约 3 oz"）写在提示里，
  // 照单备。镜像发票 calcBom 的 custom 行（同天改）。
  for (const it of customItemsOf(data)) {
    items.push({ id: customItemRowId(it.name), label: customItemLabel(it), qty: it.qty, unit: customUnitZh(it.unit), ...(it.note ? { alt: it.note } : {}), group: "custom" })
  }

  return { adults, kids, base: { adults: baseA, kids: baseK }, ...(extra > 0 ? { prepFor: { guests: baseTotal, booked: total } } : {}), menuKnown, proteinServings, items }
}

/** 多张订单的用料行 → 按品项合计（同 id 同单位相加）。 */
/**
 * 采购单位：一个购买单位能顶多少份量表需求（单位跟着 BOM 行走：oz / pcs / 份 / tbsp / 个）。
 *
 * 用来把"还差 70.3 tbsp"翻译成"买 3 盒"——老板 2026-09-25 定的口径：采购单只说
 * 瓶/盒/袋，跟师傅说的是同一种话，差几毫升是师傅现场的事。
 *
 * 注意 per 记的是"这一个包装能覆盖多少需求"，不是它的物理净重。三文鱼 1 个 = 2 份，
 * 所以 per = 2 × 4oz = 8oz；西冷一盒 ≈51oz，称重的盒子每盒不一样重，
 * per = 51 ÷ 1.1，让出来的一成就是宁多勿少的余量（和订单页"买几盒"同一个数）。
 *
 * 也正因为 per 已经含余量、买又只能整包取整，planner 不再另乘 1.1 缓冲——
 * 两层叠加会无缘无故多买一个单位。
 *
 * 两级单位（老板 2026-09-30："陈列的时候需要一个最小单位和一个较大单位"）：
 * noun/per 是**最小单位**——拆开以后也数得清的那个（三文鱼、龙虾按个）；big 是整包买的
 * 那个（袋、盒），count = 一个大单位里有几个最小单位。显示写成"1 盒 1 个"，要买按大单位。
 * 没有 big 的，最小单位就是买的单位。
 */
export type BuyUnit = { per: number; noun: string; desc: string; big?: { noun: string; count: number } }

export const BUY_UNITS: Record<string, BuyUnit> = {
  // 蛋白
  steak: { per: STEAK_PACK_OZ / BUFFER, noun: "盒", desc: "Costco Top Sirloin ≈3.2lb/盒" },
  chicken: { per: 72, noun: "盒", desc: "鸡胸盘 ≈4.5lb" },
  filet_mignon: { per: FILET_PACK_OZ / BUFFER, noun: "盒", desc: "Costco Tenderloin ≈2.3lb/盒" },
  salmon: { per: SALMON_PACK_OZ / BUFFER, noun: "盒", desc: "Costco Atlantic Salmon Fillet ≈2.57lb/盒" },
  lobster_tail: { per: 6, noun: "个", desc: "1 个 = 1 位客人，1 盒 = 2 个", big: { noun: "盒", count: 2 } },
  // 带子按个买（老板 2026-11-28）。一袋多少个老板没给，先不设大单位；原来"RD 5lb 袋 ≈ 20 人份 = 80 个"是按 1 个 ≈ 1 oz、每人 4 个推的，作废。
  scallops: { per: 1, noun: "个", desc: `10/20 规格，按个买，每人 ${PROTEIN_PORTIONS.scallops.adult} 个（小孩 ${PROTEIN_PORTIONS.scallops.child} 个）` },
  shrimp: { per: 1, noun: "只", desc: "16/20 规格，1 袋 ≈ 32–40 只（按 32 算）", big: { noun: "袋", count: SHRIMP_PER_BAG } },
  tofu: { per: 15, noun: "盒", desc: "16oz 盒 ≈ 3 人份" },
  // 生鲜
  mixed_vege: { per: 16, noun: "lb", desc: "西葫芦/西兰花/洋葱/胡萝卜随意配" },
  zucchini: { per: 11, noun: "根", desc: "" },
  broccoli: { per: 32, noun: "袋", desc: "32oz 袋" },
  onion: { per: 12, noun: "个", desc: "炒饭也用，能囤" },
  carrots: { per: 32, noun: "袋", desc: "2lb 袋" },
  eggs: { per: 1, noun: "个", desc: "combo 2 盒一提 = 36 个", big: { noun: "提", count: 36 } },
  salad: { per: 16, noun: "lb", desc: "按磅买，每人 1.2 oz（小孩一半）" },
  lime: { per: 1, noun: "个", desc: "配海鲜，每 10 人半个" },
  // 冻品 · 前菜 · 面
  gyoza: { per: 1, noun: "个", desc: "46.5oz 袋 ≈ 40 个", big: { noun: "袋", count: 40 } },
  spring_rolls: { per: 1, noun: "个", desc: "24.5oz 盒 ≈ 8 个", big: { noun: "盒", count: 8 } },
  edamame: { per: 1, noun: "袋", desc: "1 袋 = 1 份" },
  noodles: { per: 16, noun: "lb", desc: "RD pasta 10lb/箱（干面）", big: { noun: "箱", count: 10 } },
  // 调料与大宗
  fried_rice: { per: 2400, noun: "袋", desc: "50lb 生米 ≈ 2400oz 熟饭" },
  ginger_sauce: { per: 32, noun: "瓶", desc: "16oz/瓶 ≈ 8 人" },
  ginger_dressing: { per: 32, noun: "瓶", desc: "16oz/瓶 ≈ 16 人" },
  garlic_butter: { per: 16, noun: "根", desc: "1 根 = 8oz，1 盒 = 2 根", big: { noun: "盒", count: 2 } },
  fried_rice_seasoning: { per: 24, noun: "包", desc: "12oz 包 ≈ 30 人" },
  soy_sauce: { per: 1280, noun: "桶", desc: "5gal 桶" },
  teriyaki: { per: 256, noun: "桶", desc: "1gal 桶" },
  oil: { per: 1170, noun: "桶", desc: "35lb 桶" },
  sake: { per: 18, noun: "箱", desc: "1 箱 = 18L" },
}

/**
 * DIY 炒饭加的虾、鸡和正常备的是同一种货（老板 2026-09-30）：合计时并进虾、鸡胸，
 * 只要总数够就行，不单列。单子上还是分开写（按单明细看得出来是 DIY），合计和占用
 * 才并。虾按只记：16/20 规格 ≈ 18 只/lb，4 oz ≈ 4.5 只。
 */
const MERGE_INTO_PROTEIN: Record<string, { id: string; fromOz: (oz: number) => number }> = {
  diy_rice_shrimp: { id: "shrimp", fromOz: (oz) => r1((oz / 16) * SHRIMP_PER_LB) },
  diy_rice_chicken: { id: "chicken", fromOz: (oz) => r1(oz) },
}

/**
 * 蔬菜合计拆成四样（老板 2026-09-30："我需要你告诉我 broccoli zucchini carrot onion 各要多少"）。
 * 2026-10-11 起西葫芦按实测加量（10 人 3.3 根），配比不再和厨师备料单一样。
 * 2026-11-20 起净重 4:4:1:1，每人毛重 7.8 oz = 西葫芦 4.8 + 西兰花 2 + 洋葱 0.5 + 胡萝卜 0.5。
 * 厨师备料单（发票仓库 lib/pricing.ts）10-17 起改回净重每人 5 oz（菜由后勤切好装箱，师傅看到的是净重），
 * 不再跟这里的毛重走；这里的毛重只给采购用。
 */
export const VEGE_MIX: Array<{ id: string; label: string; ratio: number }> = [
  { id: "zucchini", label: "Zucchini 西葫芦", ratio: 4.8 / 7.8 },
  { id: "broccoli", label: "Broccoli 西兰花", ratio: 2 / 7.8 },
  { id: "onion", label: "Onion 洋葱", ratio: 0.5 / 7.8 },
  { id: "carrots", label: "Carrots 胡萝卜", ratio: 0.5 / 7.8 },
]

/**
 * 一位大人一份是这一行的多少（和这一行同一个单位），全量备货单用它写「够几份」对数
 * （老板 2026-12-09「需要 lb，和份数确认就行」）。小孩按半份，所以份数 = 折算人数。
 * 不按人头算的（青柠、前菜、桌椅、订单另加的）是 null。
 */
export function perServing(id: string, unit: string): number | null {
  const p = PROTEIN_PORTIONS[id]
  if (p) return p.unit === unit ? p.adult : null
  if (id === "fried_rice" && unit === "oz") return FRIED_RICE.adult
  if (id === "salad" && unit === "oz") return SALAD.adult
  if (id === "eggs") return 1
  const v = VEGE_MIX.find((x) => x.id === id)
  if (v && unit === "oz") return VEGE_OZ.adult * v.ratio
  if (id === "mixed_vege" && unit === "oz") return VEGE_OZ.adult
  if (id === "noodles" && unit === "oz") return NOODLE_PORTION.adult / NOODLE_COOKED_PER_DRY
  const m = MISC_PER_PERSON.find((x) => x.id === id)
  if (m && m.unit === unit) return m.amount
  return null
}

/** 蔬菜合计的提示：总磅数 + 四样各买几（和备货页拆出来的四行同一个算法）。 */
function vegeAlt(oz: number): string {
  const parts = VEGE_MIX.map((v) => {
    const u = BUY_UNITS[v.id]
    const name = v.label.split(" ")[1] ?? v.label
    return u ? `${name} ${Math.max(1, Math.ceil((oz * v.ratio) / u.per))} ${u.noun}` : `${name} ${r1(oz * v.ratio)} oz`
  }).join("、")
  return `上桌每人 5 oz，含去皮去头尾的损耗（西葫芦 10 人 3.3 根）：≈ ${r1(oz / 16)} lb（${parts}）`
}

/** 蔬菜合计那一行 → 四样各一行（oz），按各自的采购单位出"买几根/几袋/几个"。 */
export function splitVeg(item: PrepItem): PrepItem[] {
  return VEGE_MIX.map((v) => {
    const qty = r1(item.qty * v.ratio)
    return { id: v.id, label: v.label, qty, unit: "oz", group: "produce" as PrepGroup, alt: alt(v.id, qty, "oz") }
  })
}

/**
 * 这一行的总量是怎么算出来的（每人多少），给备货页写在数量旁边（老板 2026-10-16：
 * "我想看总重量是按每人多少算的"）。和上面的份量表同一套数，改份量这里跟着变。
 */
export function basisOf(id: string): string | null {
  const p = PROTEIN_PORTIONS[id]
  // 按个数的：虾论只，带子论个（10/20 规格，老板 2026-11-28）。
  if (p) return `每份 ${p.adult} ${p.unit === "pcs" ? (id === "scallops" ? "个" : "只") : p.unit}，小孩 ${p.child}${id === "scallops" ? "（10/20 规格）" : ""}`
  if (id === "mixed_vege") return `上桌每人 5 oz 净重；算的是去皮去头尾前的毛重，每人 ${VEGE_OZ.adult} oz（小孩一半）`
  const mix = VEGE_MIX.find((v) => v.id === id)
  if (mix) return `蔬菜毛重每人 ${VEGE_OZ.adult} oz 里占 ${Math.round(mix.ratio * 100)}%（每人约 ${r1(VEGE_OZ.adult * mix.ratio)} oz）`
  if (id === "fried_rice") return `每人 ${FRIED_RICE.adult} oz 熟饭，小孩 ${FRIED_RICE.child}`
  if (id === "salad") return `每人 ${SALAD.adult} oz，小孩一半`
  if (id === "eggs") return "每人 1 个"
  if (id === "noodles") return `点了面的每人 ${NOODLE_PORTION.adult} oz 熟面（小孩 ${NOODLE_PORTION.child}），按干面 = 熟面 ÷ ${NOODLE_COOKED_PER_DRY}`
  if (id === "gyoza") return `加购一盘 ${PORTION_POLICY.gyozaPcs} 个；送的每人 1 个`
  if (id === "spring_rolls") return `加购一盘 ${PORTION_POLICY.springRollPcs} 个；送的每人 1 个`
  if (id === "edamame") return "每份 1 袋；送的每 5 人 1 份"
  if (id === "lime") return "有海鲜的单，每 10 人半个"
  const m = MISC_PER_PERSON.find((x) => x.id === id)
  if (m) return `每人 ${m.amount} ${m.unit}`
  return null
}

export function aggregatePrep(all: PrepItem[]): PrepItem[] {
  const by = new Map<string, PrepItem>()
  for (const raw of all) {
    const m = MERGE_INTO_PROTEIN[raw.id]
    const it: PrepItem = m
      ? { id: m.id, label: PROTEIN_LABELS[m.id] ?? m.id, qty: m.fromOz(raw.qty), unit: PROTEIN_PORTIONS[m.id]?.unit ?? raw.unit, group: "protein" }
      : raw
    // 装车行按 label 分开：同一天两张单选了不同主题，盘具是两箱不同的东西，
    // 合成一行会让师傅只装一箱。食材行照旧按 id 合并。
    const key = it.group === "setup" ? `${it.id}|${it.unit}|${it.label}` : `${it.id}|${it.unit}`
    const cur = by.get(key)
    if (cur) {
      cur.qty = r1(cur.qty + it.qty)
      if (cur.servings || it.servings) {
        cur.servings = { adult: (cur.servings?.adult ?? 0) + (it.servings?.adult ?? 0), child: (cur.servings?.child ?? 0) + (it.servings?.child ?? 0) }
      }
      // 订单另加的同名项（两张单都要白米饭）：数量相加，各单不一样的备注都留着。
      if (cur.group === "custom" && it.alt && !(cur.alt ?? "").split("；").includes(it.alt)) cur.alt = cur.alt ? `${cur.alt}；${it.alt}` : it.alt
    } else by.set(key, { ...it, ...(it.servings ? { servings: { ...it.servings } } : {}) })
  }
  const out = [...by.values()]
  for (const it of out) {
    if (it.group === "custom") continue // 提示就是办公室写的备注，不换算
    if (it.id === "mixed_vege") it.alt = vegeAlt(it.qty)
    else if (it.id === "noodles" && it.servings) it.alt = noodleAlt(it.qty, it.servings)
    else it.alt = alt(it.id, it.qty, it.unit) ?? it.alt
  }
  const order: PrepGroup[] = ["protein", "produce", "frozen", "pantry", "custom", "setup"]
  out.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || b.qty - a.qty)
  return out
}
