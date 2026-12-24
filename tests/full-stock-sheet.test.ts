import assert from "node:assert/strict"
import { test } from "node:test"

import { fullAmount, fullLines, fullServings, fullStockSheetHtml, swapNote } from "../lib/full-stock-sheet"
import type { CoolerParty } from "../lib/cooler-sheet"

// 全量备货单（老板 2026-11-27「当天应该有的所有东西」「避免当天临时少东西」）。

const work = { chicken: 0, steak: 0, ribeye: 0, filet_mignon: 0, tofu: 0, mixed_vege: 0, fried_rice: 0 }
const party = (items: CoolerParty["items"], menuKnown = true): CoolerParty => ({ time: "下午 5:00", chef: null, adults: 10, kids: 0, menuKnown, work, items })

test("勾上的几场合在一起：同一样相加，蔬菜拆成四样，装备也在", () => {
  const a = party([
    { id: "steak", label: "Steak 牛排", qty: 80, unit: "oz", group: "protein" },
    { id: "mixed_vege", label: "蔬菜合计", qty: 100, unit: "oz", group: "produce" },
    { id: "chairs", label: "椅子", qty: 10, unit: "把", group: "setup" },
  ])
  const b = party([
    { id: "steak", label: "Steak 牛排", qty: 48, unit: "oz", group: "protein" },
    { id: "gyoza", label: "Gyoza 煎饺", qty: 20, unit: "pcs", group: "frozen" },
  ])
  const lines = fullLines([a, b])
  assert.deepEqual(lines.map((s) => s.title), ["肉和海鲜", "蔬菜、鸡蛋、沙拉", "前菜和面（冷冻）", "桌椅和装备"])
  assert.equal(lines[0].items[0].qty, 128)
  assert.equal(fullAmount(lines[0].items[0]), "8 lb")
  assert.equal(lines[1].items.length, 4)
  const html = fullStockSheetHtml("2026-11-28", [a, b])
  assert.match(html, /全量备货单/)
  assert.match(html, /椅子/)
  assert.match(html, /1\.5 lb/) // 煎饺 20 个按 46.5oz/40 个折磅
  assert.match(html, /10 each/) // 椅子
})

test("纸上只写 lb 和 each（老板 2026-12-09）", () => {
  const P = "protein" as const, R = "produce" as const, F = "frozen" as const, Y = "pantry" as const
  assert.equal(fullAmount({ id: "steak", qty: 725, unit: "oz", group: P }), "45.3 lb")
  assert.equal(fullAmount({ id: "lobster_tail", qty: 162, unit: "oz", group: P }), "27 each")
  assert.equal(fullAmount({ id: "shrimp", qty: 481, unit: "pcs", group: P }), "26.7 lb")
  assert.equal(fullAmount({ id: "scallops", qty: 6, unit: "pcs", group: P }), "0.4 lb")
  assert.equal(fullAmount({ id: "tofu", qty: 10, unit: "oz", group: P }), "0.6 lb")
  assert.equal(fullAmount({ id: "eggs", qty: 257, unit: "个", group: R }), "257 each")
  assert.equal(fullAmount({ id: "lime", qty: 13.5, unit: "pcs", group: R }), "14 each")
  assert.equal(fullAmount({ id: "salad", qty: 297.6, unit: "oz", group: R }), "18.6 lb") // 248 人 x 1.2 oz（老板 2026-12-11）
  assert.equal(fullAmount({ id: "gyoza", qty: 112, unit: "pcs", group: F }), "8.1 lb")
  assert.equal(fullAmount({ id: "spring_rolls", qty: 107, unit: "pcs", group: F }), "107 each")
  assert.equal(fullAmount({ id: "edamame", qty: 9, unit: "份", group: F }), "6.8 lb")
  assert.equal(fullAmount({ id: "ginger_sauce", qty: 1028, unit: "tbsp", group: Y }), "32.1 lb")
  assert.equal(fullAmount({ id: "oil", qty: 257, unit: "tbsp", group: Y }), "8 lb")
  assert.equal(fullAmount({ id: "buffet", qty: 25, unit: "guest", group: "custom" }), "25 guest")
})

test("每行写够几份，拿来和人数对（老板 2026-12-09）", () => {
  assert.equal(fullServings({ id: "steak", qty: 725, unit: "oz", group: "protein" }), 161)
  assert.equal(fullServings({ id: "shrimp", qty: 481, unit: "pcs", group: "protein" }), 96)
  assert.equal(fullServings({ id: "fried_rice", qty: 1981, unit: "oz", group: "pantry" }), 248)
  assert.equal(fullServings({ id: "ginger_sauce", qty: 1028, unit: "tbsp", group: "pantry" }), 257)
  assert.equal(fullServings({ id: "zucchini", qty: 1189, unit: "oz", group: "produce" }), 248)
  assert.equal(fullServings({ id: "salad", qty: 297.6, unit: "oz", group: "produce" }), 248)
  assert.equal(fullServings({ id: "lime", qty: 14, unit: "pcs", group: "produce" }), null)
  assert.equal(fullServings({ id: "chairs", qty: 10, unit: "把", group: "setup" }), null)
  const html = fullStockSheetHtml("2026-11-28", [party([{ id: "steak", label: "Steak 牛排", qty: 45, unit: "oz", group: "protein" }])])
  assert.match(html, /够 10 份/)
})

test("菜单没定的场提示肉没算进去", () => {
  const html = fullStockSheetHtml("2026-11-28", [party([], false)])
  assert.match(html, /有 1 场菜还没定/)
})

test("几天合成一张（老板 2026-12-24）：标题写两天，两天的量相加", () => {
  const a = party([{ id: "steak", label: "Steak 牛排", qty: 80, unit: "oz", group: "protein" }])
  const b = party([{ id: "steak", label: "Steak 牛排", qty: 48, unit: "oz", group: "protein" }])
  const html = fullStockSheetHtml(["2026-12-24", "2026-12-25"], [a, b])
  assert.match(html, /12 月 24 日 星期四 – 12 月 25 日 星期五（2 天）/)
  assert.match(html, /共 2 场 · 20 位大人/)
  assert.match(html, /8 lb/)
})

test("西葫芦和西兰花按时价互换，写两样合计（老板 2026-12-24）", () => {
  const p = party([{ id: "mixed_vege", label: "蔬菜合计", qty: 78, unit: "oz", group: "produce" }])
  const veg = fullLines([p]).find((s) => s.title === "蔬菜、鸡蛋、沙拉")!
  const note = swapNote(veg.items)
  assert.ok(note && /两样加起来差不多 4\.\d lb/.test(note), note ?? "")
  assert.match(fullStockSheetHtml("2026-12-24", [p]), /西葫芦和西兰花可以互换/)
  assert.equal(swapNote([]), null)
})
