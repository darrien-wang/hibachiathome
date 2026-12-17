// Layer-2 self-test: a party two chefs share can be split by head instead of evenly
// (lib/guest-share.ts, owner 2026-12-15 on the 12/18 lunch: 「sisi 算15的人头和steven搭」,
// 「小费之后分也按照这个人头比来分」; 2026-12-16 「结算按照26和15来算」).
// The guest_share on each assignment used to be archive-only, so the share board, the
// weekly pie and the card tip still split that 41-guest party 20.5 / 20.5.
//   npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { evenShareOf, shareFractions, shareSplitText, shareUnits } from "../lib/guest-share"
import { cardShareFor, splitCentsByWeights, splitCentsEvenly } from "../lib/card-tip-split"
import { headsAfter, headsOf, weekHeads, type BoardDay, type BoardStop } from "../lib/share-move"
import { weekShare } from "../lib/chef-share"

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`)

test("guest share · Steven 26 / Sisi 15 on 41 guests is a split by head", () => {
  const m = [{ id: "steven", guestShare: 26 }, { id: "sisi", guestShare: 15 }]
  assert.deepEqual(shareUnits(m, 41), [26, 15])
  const f = shareFractions(m, 41)!
  near(f[0] + f[1], 1)
  near(f[0], 26 / 41)
  assert.equal(shareSplitText([{ ...m[0], name: "Steven" }, { ...m[1], name: "Sisi" }], 41), "Steven 26 / Sisi 15")
})

test("guest share · nothing set, or the even number frozen at settlement, stays an even split", () => {
  assert.equal(shareUnits([{ id: "a" }, { id: "b" }], 41), null)
  assert.equal(shareUnits([{ id: "a", guestShare: null }, { id: "b", guestShare: null }], 41), null)
  // Settlement freezes Math.round(guests / n): 41 / 2 -> 21 each; a 64-guest party frozen 32 / 32.
  assert.equal(evenShareOf(41, 2), 21)
  assert.equal(shareUnits([{ id: "a", guestShare: 21 }, { id: "b", guestShare: 21 }], 41), null)
  assert.equal(shareUnits([{ id: "blu", guestShare: 32 }, { id: "steven", guestShare: 32 }], 64), null)
  assert.equal(shareFractions([{ id: "a", guestShare: 30 }], 30), null)
  assert.equal(shareSplitText([{ id: "a", name: "A" }, { id: "b", name: "B" }], 20), null)
})

test("guest share · one chef set, the other not: the other counts at the even number", () => {
  assert.deepEqual(shareUnits([{ id: "a", guestShare: 26 }, { id: "b", guestShare: null }], 41), [26, 21])
})

test("card tip split by head · $100.00 at 26 / 15 is $63.41 / $36.59 and adds up to the whole", () => {
  assert.deepEqual(splitCentsByWeights(10000, [26, 15]), [6341, 3659])
  for (const [total, w] of [[25079, [26, 15]], [1, [26, 15]], [0, [3, 1]], [99999, [5, 7, 11]], [12345, [1, 1]]] as const) {
    const parts = splitCentsByWeights(total, [...w])
    assert.equal(parts.length, w.length)
    assert.equal(parts.reduce((a, b) => a + b, 0), total)
  }
  // Equal weights give what the even split gives.
  assert.deepEqual(splitCentsByWeights(25079, [1, 1]), splitCentsEvenly(25079, 2))
  // No weight at all: even.
  assert.deepEqual(splitCentsByWeights(100, [0, 0]), [50, 50])
})

test("card tip split by head · each chef gets their part; without units it stays even", () => {
  const sharers = [{ id: "sisi-asn", createdAt: "2026-12-15T23:20:57Z" }, { id: "steven-asn", createdAt: "2026-12-15T23:20:40Z" }]
  const units = new Map([["steven-asn", 26], ["sisi-asn", 15]])
  const steven = cardShareFor(sharers, "steven-asn", units)
  const sisi = cardShareFor(sharers, "sisi-asn", units)
  assert.deepEqual(steven.units, [26, 15])
  assert.equal(steven.index, 0)
  assert.equal(steven.share(10000) + sisi.share(10000), 10000)
  assert.equal(steven.share(10000), 6341)
  assert.equal(sisi.share(10000), 3659)
  const even = cardShareFor(sharers, "steven-asn")
  assert.equal(even.units, null)
  assert.equal(even.share(10000), 5000)
  // A fixed-pay chef is not a sharer and gets none of it.
  assert.equal(cardShareFor(sharers, "fixed-asn", units).share(10000), 0)
})

const P = { busyMin: 90, busyMax: 120, arriveEarly: 10, lateOk: 30, lateLimit: 60 }
const stop = (id: string, chefIds: string[], extra: Partial<BoardStop> = {}): BoardStop => ({ id, name: id, address: "Los Angeles, CA 90001", time: "12:30", startMin: 750, guests: 41, tables: false, plan: { chefs: 2 }, difficulty: null, chefIds, ...extra })
const day = (stops: BoardStop[]): BoardDay => ({ date: "2026-12-18", stops, drive: stops.map((_, i) => stops.map((__, j) => (i === j ? 0 : 30))), params: P })

test("share board · the 12/18 lunch counts 26 for Steven and 15 for Sisi, not 20.5 each", () => {
  const lunch = stop("lunch", ["steven", "sisi"], { shares: { steven: 26 / 41, sisi: 15 / 41 } })
  near(headsOf(lunch, "steven"), 26)
  near(headsOf(lunch, "sisi"), 15)
  const h = weekHeads([day([lunch, stop("other", ["sisi"], { guests: 10, plan: { chefs: 1 } })])])
  near(h.get("steven")!.heads, 26)
  near(h.get("sisi")!.heads, 25)
  // A party without shares still splits evenly.
  near(headsOf(stop("even", ["a", "b"], { guests: 32.5 }), "a"), 16.25)
})

test("share board · dragging a chef in or out goes back to an even split, the same team keeps the split", () => {
  const lunch = stop("lunch", ["steven", "sisi"], { shares: { steven: 26 / 41, sisi: 15 / 41 } })
  near(headsAfter(lunch, ["sisi", "steven"], "sisi"), 15)
  near(headsAfter(lunch, ["steven", "gary"], "gary"), 20.5)
  near(headsAfter(lunch, ["steven", "gary"], "steven"), 20.5)
  assert.equal(headsAfter(lunch, ["steven", "gary"], "sisi"), 0)
})

test("weekly pie · a shift split by head counts its part, and says how it was split", () => {
  const shift = (frac: number) => ({ orderId: "lunch", date: "2026-12-18", eventStart: "2026-12-18T12:30:00+00:00", customer: "lunch", address: null, counts: { adults: 41, kids: 0 }, team: [{ id: "st" }, { id: "si" }], orderStatus: "confirmed", shareFrac: frac, split: "Steven 26 / Sisi 15" })
  const r = weekShare([{ id: "st", name: "Steven", shifts: [shift(26 / 41)] }, { id: "si", name: "Sisi", shifts: [shift(15 / 41)] }], [], "2026-12-14", "2026-12-20")
  near(r.totalHeads, 41)
  const by = new Map(r.slices.map((s) => [s.label, s]))
  near(by.get("Steven")!.heads, 26)
  near(by.get("Sisi")!.heads, 15)
  assert.equal(by.get("Sisi")!.parties[0].split, "Steven 26 / Sisi 15")
})
