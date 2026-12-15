import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { CHANNEL_LABELS, isMessageChannel } from "../lib/channel-messages"
import { CHANNEL_STATUSES, STATUS_LABELS, hasNumbers } from "../lib/sales-channels"

// 全渠道统一在工作台（2026-12-14）：the desk CLI, the workbench and the API must agree on the channel keys,
// or a Viator / TikTok message the desk copies is refused ("channel must be one of ...").

test("the booking platforms and TikTok are message channels", () => {
  for (const k of ["yelp", "facebook", "instagram", "tiktok", "airbnb", "viator", "getyourguide", "gigsalad", "cozymeal", "batch", "thehostco"]) {
    assert.equal(isMessageChannel(k), true, k)
  }
  assert.equal(isMessageChannel("sms"), false)
  assert.equal(isMessageChannel("toString"), false)
})

test("desk.py CHANNEL_NAMES has exactly the workbench's channel keys", () => {
  const py = readFileSync(new URL("../scripts/desk/desk.py", import.meta.url), "utf8")
  const block = py.match(/CHANNEL_NAMES = \{([\s\S]*?)\}/)
  assert.ok(block, "CHANNEL_NAMES not found in desk.py")
  const keys = [...block[1].matchAll(/"([a-z_]+)":/g)].map((m) => m[1]).sort()
  assert.deepEqual(keys, Object.keys(CHANNEL_LABELS).sort())
})

test("every channel status has a Chinese label", () => {
  for (const s of CHANNEL_STATUSES) assert.ok(STATUS_LABELS[s], s)
})

test("phone / e-mail rows have no numbers of their own", () => {
  assert.equal(hasNumbers({ lead_channels: [], acq_channels: [] }), false)
  assert.equal(hasNumbers({ lead_channels: ["airbnb"], acq_channels: [] }), true)
})
