// The five shots the prep sheet files under order_photos.phase, as the workbench
// shows them (owner 2026-12-07: four shots every party - sizzle and plated are new).
//   npm test
import assert from "node:assert/strict"
import { test } from "node:test"

import { albumShotPhases, NEW_SHOTS_SINCE, requiredShots, SHOT_LABEL_ZH, SHOT_PHASES, shotTagZh } from "../lib/chef-shots"

test("phases: the five the prep sheet writes, each with a name", () => {
  assert.deepEqual([...SHOT_PHASES], ["setup", "volcano", "sizzle", "plated", "after"])
  for (const p of SHOT_PHASES) assert.ok(SHOT_LABEL_ZH[p].length > 0)
})

test("media library tag: short name per shot, anything unknown reads as 更多", () => {
  assert.equal(shotTagZh("setup"), "全景")
  assert.equal(shotTagZh("volcano"), "洋葱火山")
  assert.equal(shotTagZh("sizzle"), "下锅")
  assert.equal(shotTagZh("plated"), "出锅")
  assert.equal(shotTagZh("after"), "更多")
  assert.equal(shotTagZh("whatever"), "更多")
  assert.equal(shotTagZh(null), "更多")
})

test("required shots: two before 12-08, four from 12-08 on (Pacific midnight)", () => {
  assert.equal(NEW_SHOTS_SINCE, "2026-12-08T08:00:00Z")
  assert.deepEqual(requiredShots([]), ["setup", "volcano"])
  assert.deepEqual(requiredShots(["2026-11-22T03:10:00+00:00", "2026-12-08T07:59:59+00:00"]), ["setup", "volcano"])
  assert.deepEqual(requiredShots(["2026-12-08T08:00:00+00:00"]), ["setup", "volcano", "sizzle", "plated"])
  assert.deepEqual(requiredShots([null, undefined, "2026-12-13T02:00:00.123456+00:00"]), ["setup", "volcano", "sizzle", "plated"])
})

test("party album seeds: everything but the empty-table setup, unless asked", () => {
  assert.deepEqual(albumShotPhases(false), ["volcano", "sizzle", "plated", "after"])
  assert.deepEqual(albumShotPhases(true), ["setup", "volcano", "sizzle", "plated", "after"])
})
