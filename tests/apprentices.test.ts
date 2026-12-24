// 学徒占位 (owner 2026-12-18, lib/apprentices.ts): a chef brings an apprentice; the order only holds a
// placeholder (a name, and which chef). It lives on orders.dispatch_plan.apprentices: nothing that reads the
// plan may see it, nothing that rewrites the plan may drop it, and it never becomes a staffing row, so pay,
// heads, settlement, card tips and the share board stay the chefs' alone.
//   npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { effectivePlan, normalizeDispatchPlan, rulePlan } from "../lib/dispatch-plan"
import { lintOrderStaffing, planForOrder } from "../lib/dispatch-plan-order"
import { headsOf, shortOf, weekHeads, type BoardDay, type BoardStop } from "../lib/share-move"
import { keepOutsourcedMark, outsourcedMark, withOutsourcedMark, type OutsourcedMark } from "../lib/outsourced"
import {
  APPRENTICE_DEFAULT_NAME,
  APPRENTICE_NAME_MAX,
  apprenticeLabel,
  apprenticeName,
  apprenticesInCell,
  apprenticesOf,
  keepApprentices,
  MAX_APPRENTICES,
  nextApprentices,
  strandedApprentices,
  withApprentices,
  type Apprentice,
} from "../lib/apprentices"

const CHEF_A = "11111111-2222-4333-8444-555555555555"
const CHEF_B = "66666666-7777-4888-8999-aaaaaaaaaaaa"
const CHEF_C = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff"
const AT = "2026-12-18T22:30:00.000Z"
const OWNER_PLAN = { chefs: 1, grills: 1, source: "owner", stations_note: null, heads: 32, set_by: "workbench:owner", set_at: "2026-12-18T22:20:00Z" }
const MARK: OutsourcedMark = { at: "2026-11-18T20:00:00.000Z", by: "workbench:owner", invoice_token: "AbCdEfGhIjKlMnOpQrStUvWxYz012-_9" }
const one = (name: string, withId: string | null): Apprentice => ({ name, with: withId, at: AT, by: "workbench:owner" })

test("read · the list off dispatch_plan: names cleaned, chef ids checked, garbage dropped", () => {
  const plan = {
    ...OWNER_PLAN,
    apprentices: [
      { name: "  Apprentice   One ", with: CHEF_A.toUpperCase(), at: AT, by: "workbench:owner" },
      { name: "", with: "not-a-uuid" },
      "nonsense",
      null,
      { with: CHEF_B },
    ],
  }
  assert.deepEqual(apprenticesOf(plan), [
    { name: "Apprentice One", with: CHEF_A, at: AT, by: "workbench:owner" },
    { name: APPRENTICE_DEFAULT_NAME, with: null, at: null, by: null },
    { name: APPRENTICE_DEFAULT_NAME, with: CHEF_B, at: null, by: null },
  ])
  assert.deepEqual(apprenticesOf(OWNER_PLAN), [])
  assert.deepEqual(apprenticesOf(null), [])
  assert.deepEqual(apprenticesOf({ apprentices: "x" }), [])
  assert.deepEqual(apprenticesOf([{ name: "x" }]), [])
  const many = { apprentices: Array.from({ length: MAX_APPRENTICES + 3 }, (_, i) => ({ name: `A${i}` })) }
  assert.equal(apprenticesOf(many).length, MAX_APPRENTICES)
})

test("read · a typed name is one short line; nothing typed is 学徒", () => {
  assert.equal(apprenticeName("  x\n\ty  "), "x y")
  assert.equal(apprenticeName("a\u2028b"), "a b")
  assert.equal(apprenticeName(""), APPRENTICE_DEFAULT_NAME)
  assert.equal(apprenticeName("   "), APPRENTICE_DEFAULT_NAME)
  assert.equal(apprenticeName(null), APPRENTICE_DEFAULT_NAME)
  assert.equal(apprenticeName(42), APPRENTICE_DEFAULT_NAME)
  assert.equal(Array.from(apprenticeName("学".repeat(40))).length, APPRENTICE_NAME_MAX)
  assert.equal(apprenticeName("😀".repeat(30)), "😀".repeat(APPRENTICE_NAME_MAX))
})

test("write · on and off keeps the rest of the plan (and the outsourced mark) exactly as stored", () => {
  const stored = { ...OWNER_PLAN, outsourced: { ...MARK, extra: "kept" } }
  const on = withApprentices(stored, [one("A", CHEF_A)])
  assert.deepEqual(on, { ...stored, apprentices: [{ name: "A", with: CHEF_A, at: AT, by: "workbench:owner" }] })
  assert.deepEqual(withApprentices(on, []), stored)
  assert.equal(withApprentices({ apprentices: [{ name: "A" }] }, []), null)
  assert.deepEqual(withApprentices(null, [one("A", null)]), { apprentices: [{ name: "A", with: null, at: AT, by: "workbench:owner" }] })
  assert.equal(withApprentices(null, []), null)
  // The outsourced writer keeps the list; the apprentice writer keeps the mark.
  assert.deepEqual(apprenticesOf(withOutsourcedMark(on, MARK)), [one("A", CHEF_A)])
  assert.deepEqual(outsourcedMark(withApprentices(withOutsourcedMark(OWNER_PLAN, MARK), [one("A", null)])), MARK)
})

test("invisible · the plan readers (chef sheet, rule, lint, day map) see the same plan with or without them", () => {
  const withList = { ...OWNER_PLAN, apprentices: [{ name: "A", with: CHEF_A }] }
  assert.deepEqual(normalizeDispatchPlan(withList), normalizeDispatchPlan(OWNER_PLAN))
  assert.deepEqual(effectivePlan(withList, 32), effectivePlan(OWNER_PLAN, 32))
  // A plan holding nothing but apprentices is no plan: the headcount rule still decides.
  assert.equal(normalizeDispatchPlan({ apprentices: [{ name: "A" }] }), null)
  assert.deepEqual(effectivePlan({ apprentices: [{ name: "A" }] }, 32), effectivePlan(null, 32))
  const order = { guest_adult_count: 30, guest_child_count: 4, event_start: "2026-12-24T19:00:00+00:00", invoice_data: null }
  assert.deepEqual(planForOrder({ ...order, dispatch_plan: withList }), planForOrder({ ...order, dispatch_plan: OWNER_PLAN }))
})

test("carry · a writer that rebuilds the plan keeps them (set_dispatch_plan, promise capture, backfill)", () => {
  const stored = { ...OWNER_PLAN, outsourced: MARK, apprentices: [{ name: "A", with: CHEF_A, at: AT, by: "workbench:owner", extra: "kept as stored" }] }
  const next = { ...rulePlan(32, AT), promise: null }
  assert.deepEqual(keepApprentices(stored, next), { ...next, apprentices: stored.apprentices })
  assert.deepEqual(keepApprentices(stored, keepOutsourcedMark(stored, next)), { ...next, outsourced: MARK, apprentices: stored.apprentices })
  assert.deepEqual(keepApprentices(OWNER_PLAN, next), next)
  assert.deepEqual(keepApprentices(null, next), next)
  assert.deepEqual(keepApprentices({ apprentices: [] }, next), next)
})

test("edit · the asked-for list as stored: kept entries keep when / by whom, new ones are stamped, over the cap is refused", () => {
  const cur = [one("A", CHEF_A), { name: "B", with: null, at: "2026-12-01T00:00:00.000Z", by: "workbench:agent" }]
  const next = nextApprentices(cur, [{ name: " B " }, { name: "A", with: CHEF_A }, { name: "", with: CHEF_B }], "2026-12-19T01:00:00.000Z", "workbench:owner")
  assert.deepEqual(next, [
    { name: "B", with: null, at: "2026-12-01T00:00:00.000Z", by: "workbench:agent" },
    one("A", CHEF_A),
    { name: APPRENTICE_DEFAULT_NAME, with: CHEF_B, at: "2026-12-19T01:00:00.000Z", by: "workbench:owner" },
  ])
  // Two of the same name and chef: each kept entry is used once.
  const twins = nextApprentices([one("A", null)], [{ name: "A" }, { name: "A" }], "2026-12-19T01:00:00.000Z", "workbench:owner")
  assert.deepEqual(twins, [one("A", null), { name: "A", with: null, at: "2026-12-19T01:00:00.000Z", by: "workbench:owner" }])
  assert.deepEqual(nextApprentices(cur, [], AT, "x"), [])
  assert.equal(nextApprentices(cur, "A", AT, "x"), null)
  assert.equal(nextApprentices(cur, Array.from({ length: MAX_APPRENTICES + 1 }, () => ({ name: "A" })), AT, "x"), null)
})

test("board · each apprentice shows once per order: with its chef, loose and stranded ones on the first chef", () => {
  const list = [one("A", CHEF_A), one("B", CHEF_B), one("Loose", null), one("Gone", CHEF_C)]
  const names = (xs: Array<{ name: string }>) => xs.map((x) => x.name)
  assert.deepEqual(names(apprenticesInCell(list, [CHEF_A, CHEF_B], CHEF_A)), ["A", "Loose", "Gone"])
  assert.deepEqual(names(apprenticesInCell(list, [CHEF_A, CHEF_B], CHEF_B)), ["B"])
  assert.deepEqual(apprenticesInCell(list, [CHEF_A, CHEF_B], null), [])
  assert.deepEqual(apprenticesInCell(list, [CHEF_A, CHEF_B], CHEF_C), [])
  const cell = apprenticesInCell(list, [CHEF_A, CHEF_B], CHEF_A)
  assert.deepEqual(cell.map((a) => [a.index, a.stranded]), [[0, false], [2, false], [3, true]])
  // Nobody cooking yet: all of them on the unassigned card; the ones with a chef are stranded.
  assert.deepEqual(apprenticesInCell(list, [], null).map((a) => [a.name, a.stranded]), [["A", true], ["B", true], ["Loose", false], ["Gone", true]])
  assert.deepEqual(apprenticesInCell([], [CHEF_A], CHEF_A), [])
  assert.deepEqual(names(strandedApprentices(list, [CHEF_A.toUpperCase(), CHEF_B])), ["Gone"])
  assert.equal(apprenticeLabel(one("A", CHEF_A), (id) => (id === CHEF_A ? "Chef A" : null)), "A（跟 Chef A）")
  assert.equal(apprenticeLabel(one("A", CHEF_C), () => null), "A")
  assert.equal(apprenticeLabel(one("A", null)), "A")
})

test("heads · the share board's heads never count an apprentice", () => {
  const stop: BoardStop = { id: "o1", name: "P", address: "", time: "7:00 PM", startMin: 1140, guests: 32, tables: false, plan: { chefs: 1 }, difficulty: null, chefIds: [CHEF_A] }
  const withApp: BoardStop = { ...stop, apprentices: [one("A", CHEF_A)] }
  assert.equal(headsOf(withApp, CHEF_A), headsOf(stop, CHEF_A))
  assert.equal(headsOf(withApp, CHEF_A), 32)
  const day = (s: BoardStop): BoardDay => ({ date: "2026-12-24", stops: [s], drive: [[0]], params: { busyMin: 90, busyMax: 120, arriveEarly: 10, lateOk: 15, lateLimit: 60 } })
  assert.deepEqual([...weekHeads([day(withApp)]).entries()], [...weekHeads([day(stop)]).entries()])
})

test("lint · an apprentice fills a chef's seat (owner 2026-12-24): two planned, one cooking + an apprentice is enough", () => {
  const party = { guest_adult_count: 40, guest_child_count: 0, event_start: "2027-03-01T19:00:00+00:00", invoice_data: null }
  const two = { chefs: 2, grills: 2, source: "owner", stations_note: null, heads: 40, set_by: "workbench:owner", set_at: AT }
  const plain = lintOrderStaffing({ ...party, dispatch_plan: two }, { cooks: 1, helpers: 0 }).map((x) => x.code)
  const withApp = lintOrderStaffing({ ...party, dispatch_plan: { ...two, apprentices: [{ name: "A", with: CHEF_A }] } }, { cooks: 1, helpers: 0 }).map((x) => x.code)
  assert.ok(plain.includes("chefs_short"))
  assert.ok(!withApp.includes("second_cook_missing"))
  assert.ok(!withApp.includes("chefs_short"))
  // No chef on the order: an apprentice alone fills nothing.
  const alone = lintOrderStaffing({ ...party, dispatch_plan: { ...two, apprentices: [{ name: "A", with: null }] } }, { cooks: 0, helpers: 0 }).map((x) => x.code)
  assert.ok(alone.includes("chefs_short"))
  // One chef planned and cooking: an apprentice adds no issue of its own.
  const solo = { chefs: 1, grills: 1, source: "owner", stations_note: null, heads: 25, set_by: "workbench:owner", set_at: AT }
  const small = { ...party, guest_adult_count: 25 }
  assert.deepEqual(
    lintOrderStaffing({ ...small, dispatch_plan: { ...solo, apprentices: [{ name: "A", with: CHEF_A }] } }, { cooks: 1, helpers: 0 }),
    lintOrderStaffing({ ...small, dispatch_plan: solo }, { cooks: 1, helpers: 0 }),
  )
})

test("board · an apprentice takes a chef's seat: a two-chef order with one chef + an apprentice is not short", () => {
  const stop: BoardStop = { id: "o1", name: "P", address: "", time: "5:00 PM", startMin: 1020, guests: 26, tables: false, plan: { chefs: 2 }, difficulty: null, chefIds: [CHEF_A] }
  const day = (s: BoardStop): BoardDay => ({ date: "2026-12-25", stops: [s], drive: [[0]], params: { busyMin: 90, busyMax: 120, arriveEarly: 10, lateOk: 15, lateLimit: 60 } })
  assert.equal(shortOf(day(stop), stop), 1)
  const withApp: BoardStop = { ...stop, apprentices: [one("学徒", CHEF_A)] }
  assert.equal(shortOf(day(withApp), withApp), 0)
  const nobody: BoardStop = { ...withApp, chefIds: [] }
  assert.equal(shortOf(day(nobody), nobody), 2)
})

// The writers live in route handlers and scripts that need a database: check the source says what it must.
const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8")
const caseBlock = (code: string, name: string) => {
  const start = code.indexOf(`case "${name}": {`)
  assert.ok(start >= 0, `${name} is handled`)
  const end = code.indexOf("\n      case \"", start + 10)
  return code.slice(start, end > start ? end : undefined)
}

test("source · every plan rewriter keeps them; outsourcing takes them off with the chefs", () => {
  const chefs = src("app/api/admin/chefs/route.ts")
  const setPlan = caseBlock(chefs, "set_dispatch_plan")
  assert.match(setPlan, /keepApprentices\(prevPlan, keepOutsourcedMark\(prevPlan, plan\)\)/)
  assert.match(setPlan, /dispatch_plan: stored,/)
  assert.match(src("lib/promise-capture.ts"), /dispatch_plan: keepApprentices\(order\.dispatch_plan, keepOutsourcedMark\(order\.dispatch_plan, plan\)\)/)
  assert.match(src("scripts/backfill-dispatch-plan.ts"), /dispatch_plan: keepApprentices\(c\.order\.dispatch_plan, keepOutsourcedMark\(c\.order\.dispatch_plan, c\.plan\)\)/)
  assert.match(caseBlock(chefs, "set_outsourced"), /withApprentices\(withOutsourcedMark\(rawPlan, mark\), \[\]\)/)
  assert.match(src("app/api/admin/day-map/route.ts"), /apprentices: apprenticesOf\(r\.dispatch_plan\)/)
})

test("source · set_apprentices is the owner's, writes only the plan, and texts nobody", () => {
  const chefs = src("app/api/admin/chefs/route.ts")
  assert.match(chefs, /const OWNER_ACTIONS = new Set\(\[[^\]]*"set_apprentices"/)
  const block = caseBlock(chefs, "set_apprentices")
  assert.match(block, /withApprentices\(rawA, after\)/)
  assert.match(block, /action: "apprentices_set"/)
  assert.doesNotMatch(block, /order_staff_assignments"\)\.(insert|update|upsert|delete)/)
  assert.doesNotMatch(block, /sendSms|sendSheet|notify|twilio|chef_sheet/i)
})
