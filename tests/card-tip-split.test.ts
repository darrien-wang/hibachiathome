// Layer-2 self-test: the card tip on a party with several chefs is split evenly
// (lib/card-tip-split.ts, owner 2026-12-06 on Kande 12/5: 「两个师傅的小费也要均分」).
// Before, "客人刷卡" put the whole party's tip (net − balance) on whichever chef it
// was clicked for, so recording it for both chefs paid the tip twice.
//   npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { cardShareFor, orderSharers, splitCentsEvenly } from "../lib/card-tip-split"

test("card tip split · Kande 12/5: $250.78 between two chefs is $125.39 each", () => {
  assert.deepEqual(splitCentsEvenly(25078, 2), [12539, 12539])
})

test("card tip split · the odd cents go to the first chefs and the shares add up to the whole", () => {
  assert.deepEqual(splitCentsEvenly(25079, 2), [12540, 12539])
  assert.deepEqual(splitCentsEvenly(100, 3), [34, 33, 33])
  for (const [total, n] of [[1, 2], [99999, 7], [0, 3], [5, 1]] as const) {
    const parts = splitCentsEvenly(total, n)
    assert.equal(parts.length, n)
    assert.equal(parts.reduce((a, b) => a + b, 0), total)
  }
})

test("card tip split · one chef keeps the whole tip, a bad n counts as one", () => {
  assert.deepEqual(splitCentsEvenly(25078, 1), [25078])
  assert.deepEqual(splitCentsEvenly(25078, 0), [25078])
  assert.deepEqual(splitCentsEvenly(-5, 2), [0, 0])
})

const blu = { id: "a-blu", createdAt: "2026-12-05T06:51:00Z" }
const steven = { id: "a-steven", createdAt: "2026-12-05T06:51:01Z" }

test("card tip split · each chef gets their own share, by who was assigned first", () => {
  const forBlu = cardShareFor([steven, blu], "a-blu")
  const forSteven = cardShareFor([steven, blu], "a-steven")
  assert.equal(forBlu.n, 2)
  assert.equal(forBlu.index, 0)
  assert.equal(forSteven.index, 1)
  assert.equal(forBlu.share(25079) + forSteven.share(25079), 25079)
  assert.equal(forBlu.share(25079), 12540)
  assert.equal(forSteven.share(25079), 12539)
  assert.deepEqual(orderSharers([steven, blu]).map((s) => s.id), ["a-blu", "a-steven"])
})

test("card tip split · a chef not in the split (fixed pay) gets none of it, nobody to split with keeps it all", () => {
  const fixed = cardShareFor([blu, steven], "a-fixed")
  assert.equal(fixed.n, 2)
  assert.equal(fixed.index, -1)
  assert.equal(fixed.share(25078), 0)
  const alone = cardShareFor([], "a-fixed")
  assert.equal(alone.n, 1)
  assert.equal(alone.share(25078), 25078)
})
