// 师傅盘点（2026-11-26，lib/stocktake.ts）：整包按规格、散的称重或数个数，都换成库存基准单位。
//   npm test
import { test } from "node:test"
import assert from "node:assert/strict"

import { STOCK_ITEMS, cleanLine, describeTotal, isDue, itemDef, lineText, looseUnits, totalBase, type CountLine } from "../lib/stocktake"
import { STOCK_UNITS } from "../lib/pantry"

const def = (k: string) => {
  const d = itemDef(k)
  assert.ok(d, k)
  return d
}

test("stocktake · order is short shelf-life first, the owner's 13 in his order", () => {
  assert.deepEqual(
    STOCK_ITEMS.slice(0, 13).map((i) => i.key),
    ["chicken", "steak", "filet_mignon", "salad", "zucchini", "broccoli", "shrimp", "salmon", "lobster_tail", "scallops", "gyoza", "spring_rolls", "edamame"],
  )
  for (const i of STOCK_ITEMS) assert.ok(STOCK_UNITS[i.key], `${i.key} has a pantry unit`)
})

test("stocktake · edamame: 12 oz bags and 16 oz bags plus a loose weigh, in 份 (12 oz)", () => {
  const e = def("edamame")
  const lines: CountLine[] = [
    { kind: "pack", specId: "b:edamame:12", specLabel: "12 oz/包", amount: 12, unit: "oz", packs: 4 },
    { kind: "pack", specId: "x", specLabel: "16 oz/包", amount: 16, unit: "oz", packs: 3 },
    { kind: "loose", amount: 0.75, unit: "lb" },
  ]
  assert.equal(totalBase(e, lines), 9) // 48 + 48 + 12 oz = 108 oz = 9 份
  assert.equal(lineText(e, lines[1]), "16 oz/包 × 3")
})

test("stocktake · chicken trays plus a loose tray weighed, in oz with guests", () => {
  const c = def("chicken")
  const total = totalBase(c, [
    { kind: "pack", specId: "b:chicken:tray", specLabel: "一盘 ≈4.5 lb", amount: 4.5, unit: "lb", packs: 3 },
    { kind: "loose", amount: 2.5, unit: "lb" },
  ])
  assert.equal(total, 256)
  assert.equal(describeTotal(c, total), "256 oz（16 lb） · ≈ 51 人份")
})

test("stocktake · counted by the piece: shrimp 只, lobster tails 6 oz, salmon portions 8 oz, zucchini 11 oz", () => {
  assert.equal(totalBase(def("shrimp"), [{ kind: "pack", specId: "b:shrimp:bag", specLabel: "一袋", amount: 32, unit: "piece", packs: 2 }, { kind: "loose", amount: 12, unit: "piece" }]), 76)
  assert.equal(totalBase(def("shrimp"), [{ kind: "loose", amount: 1, unit: "lb" }]), 18)
  assert.equal(totalBase(def("lobster_tail"), [{ kind: "loose", amount: 5, unit: "piece" }]), 30)
  assert.equal(totalBase(def("salmon"), [{ kind: "loose", amount: 3, unit: "piece" }]), 24)
  assert.equal(totalBase(def("zucchini"), [{ kind: "loose", amount: 4, unit: "piece" }]), 44)
  assert.deepEqual(looseUnits(def("shrimp")), ["piece", "lb", "oz"])
  assert.deepEqual(looseUnits(def("eggs")), ["piece"])
})

test("stocktake · scallops are kept and counted by the piece since 2026-11-28 (5 a guest since 2026-12-26); weighed ones go at 1 oz a scallop", () => {
  const s = def("scallops")
  assert.equal(STOCK_UNITS.scallops, "pcs")
  assert.deepEqual(looseUnits(s), ["piece", "lb", "oz"])
  assert.equal(totalBase(s, [{ kind: "loose", amount: 30, unit: "piece" }]), 30)
  assert.equal(describeTotal(s, 30), "30 个 · ≈ 6 人份")
  assert.equal(totalBase(s, [{ kind: "loose", amount: 1, unit: "lb" }]), 16)
  assert.deepEqual(s.specs, [], "no whole-bag spec until the owner says how many a bag holds")
})

test("stocktake · nothing left is an empty list = 0; junk lines are refused", () => {
  assert.equal(totalBase(def("gyoza"), []), 0)
  assert.equal(cleanLine(def("eggs"), { kind: "loose", amount: 2, unit: "lb" }), null, "eggs cannot be weighed")
  assert.equal(cleanLine(def("chicken"), { kind: "loose", amount: -1, unit: "lb" }), null)
  assert.equal(cleanLine(def("chicken"), { kind: "pack", amount: 4.5, unit: "lb", packs: "x" }), null)
  assert.deepEqual(cleanLine(def("chicken"), { kind: "loose", amount: 3, unit: "lb", extra: 1 }), { kind: "loose", amount: 3, unit: "lb" })
})

test("stocktake · due: short shelf-life every PT day, frozen after 7 days", () => {
  const now = Date.parse("2026-11-26T20:00:00Z") // 12:00 PT
  assert.equal(isDue("meat", "2026-11-26T16:00:00Z", now), false) // 08:00 PT same day
  assert.equal(isDue("meat", "2026-11-26T07:00:00Z", now), true) // 23:00 PT the day before
  assert.equal(isDue("frozen", "2026-11-22T20:00:00Z", now), false)
  assert.equal(isDue("frozen", "2026-11-18T20:00:00Z", now), true)
  assert.equal(isDue("app", null, now), true)
})

import { normalizeAi, filledSummary } from "../lib/stocktake-ai"

test("stocktake ai · model answer becomes the same lines a tap makes; unknown specs ask, new packs wait to be created", () => {
  const custom = [{ id: "11111111-1111-1111-1111-111111111111", item_key: "edamame", label: "Costco 3 lb", amount: 3, unit: "lb" as const, created_by: "Blu" }]
  const r = normalizeAi(
    {
      items: [
        { item_key: "chicken", mode: "replace", lines: [{ kind: "pack", spec_id: "b:chicken:tray", packs: 3 }, { kind: "loose", amount: "2.5", unit: "lb" }] },
        { item_key: "edamame", lines: [{ kind: "pack_new", amount: 20, unit: "oz", packs: 2 }, { kind: "pack_new", amount: 12, unit: "oz", packs: 4 }, { kind: "pack", spec_id: custom[0].id, packs: 1 }] },
        { item_key: "gyoza", zero: true },
        { item_key: "shrimp", lines: [{ kind: "pack", spec_id: "nope", packs: 2 }] },
        { item_key: "unicorn", lines: [{ kind: "loose", amount: 1, unit: "lb" }] },
        { item_key: "eggs", lines: [{ kind: "loose", amount: 2, unit: "lb" }] },
      ],
      restock: [{ item_key: "soy_sauce", level: "low" }, { item_key: "chicken", level: "out" }],
      questions: ["虾是几袋？"],
      say: "鸡肉 3 盘 + 散 2.5 磅",
    },
    custom,
  )
  assert.deepEqual(r.items.map((i) => i.key), ["chicken", "edamame", "gyoza"])
  assert.deepEqual(r.items[0].lines[1], { kind: "loose", amount: 2.5, unit: "lb" })
  // 20 oz is new -> pending; 12 oz matches the built-in spec -> a normal pack line
  assert.equal(r.items[1].lines[0].kind, "pending")
  assert.deepEqual(r.items[1].lines[1], { kind: "pack", specId: "b:edamame:12", specLabel: "12 oz/包", amount: 12, unit: "oz", packs: 4 })
  assert.equal((r.items[1].lines[2] as { specLabel: string }).specLabel, "Costco 3 lb")
  assert.deepEqual(r.items[2], { key: "gyoza", mode: "replace", lines: [] })
  assert.deepEqual(r.restock, [{ key: "soy_sauce", level: "low" }])
  assert.ok(r.questions.some((q) => q.includes("虾")))
  assert.ok(r.questions.some((q) => q.includes("鸡蛋")), "eggs by weight is refused with a question")
  assert.deepEqual(filledSummary([{ key: "gyoza", lines: [] }]), ["饺子：没有了（0 pcs）"])
})

import { normalizeDecimal } from "../lib/stocktake"

test("stocktake · decimals can be typed: '2.' stays, Chinese 。and comma are a decimal point (owner 2026-11-26)", () => {
  assert.equal(normalizeDecimal("25."), "25.")
  assert.equal(normalizeDecimal("2。5"), "2.5")
  assert.equal(normalizeDecimal("2,5"), "2.5")
  assert.equal(normalizeDecimal("1.2.3"), "1.23")
  assert.equal(normalizeDecimal("3 lb"), "3")
})
