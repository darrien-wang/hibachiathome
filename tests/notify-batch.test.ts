// 「通知改动」每位师傅一条短信（老板 2026-12-24：调排班短信太多，师傅会乱）。
import test from "node:test"
import assert from "node:assert/strict"
import { batchNoticeText, sheetStates, type PartyRef } from "../lib/chef-notify"
import { notifyPreviewLines } from "../lib/notify-preview"

const party = (id: string, start: string, name: string, city: string): PartyRef => ({ id, customer_name: name, event_start: start, event_address: `1 Main St, ${city}, CA 90000`, source_metadata: null })

test("batch text · one text: new parties with their links first, then the ones he is off, by start time", () => {
  const body = batchNoticeText(
    [{ party: party("a", "2026-12-25T16:30:00+00:00", "Alexandria Smith", "Irvine"), url: "https://invoice.realhibachi.com/chef/AAA" }],
    [
      { party: party("k", "2026-12-25T17:00:00+00:00", "Karen Lee", "Pasadena"), cancelled: false, hadSheet: true },
      { party: party("g", "2026-12-24T17:00:00+00:00", "Gabriela Hofer", "Arcadia"), cancelled: true, hadSheet: false },
    ],
  )
  const lines = body.split("\n")
  assert.equal(lines[0], "Real Hibachi 排班有变动，以这条短信为准：")
  assert.match(lines[1], /^新加：12月25日下午4:30 .*Alexandria.*备料单：https:\/\/invoice\.realhibachi\.com\/chef\/AAA$/)
  assert.match(lines[2], /^不用去了：12月24日下午5:00 .*Gabriela.*（派对取消了）。$/)
  assert.doesNotMatch(lines[2], /作废/)
  assert.match(lines[3], /^不用去了：12月25日下午5:00 .*Karen.*，之前那张备料单作废。$/)
  assert.equal(lines.length, 4)
})

test("preview · the confirm dialog lists one line per chef", () => {
  const names: Record<string, string> = { s: "Steven", g: "Gary", u: "Sunny" }
  const lines = notifyPreviewLines(
    [
      { label: "12/25 4:30 PM Alexandria", add: ["s"], remove: ["u"] },
      { label: "12/25 5:00 PM Karen", add: ["g"], remove: ["s"] },
      { label: "12/24 5:00 PM Gabriela", add: [], remove: ["u"] },
    ],
    (id) => names[id],
  )
  assert.deepEqual(lines, [
    "Steven：新加 12/25 4:30 PM Alexandria（带备料单）；不用去 12/25 5:00 PM Karen",
    "Sunny：不用去 12/25 4:30 PM Alexandria、12/24 5:00 PM Gabriela",
    "Gary：新加 12/25 5:00 PM Karen（带备料单）",
  ])
})

test("board colors · sheetStates: seen / sent / stale, and nobody for one who never got it", () => {
  const sent = "2026-12-24T20:00:00Z"
  const states = sheetStates(
    ["a", "b", "c", "d", "e"],
    [
      { staff_member_id: "a", sent_via: "twilio", first_opened_at: "2026-12-24T20:05:00Z", revoked_at: null, sent_at: sent },
      { staff_member_id: "b", sent_via: "twilio", first_opened_at: null, revoked_at: null, sent_at: sent },
      { staff_member_id: "c", sent_via: "twilio", first_opened_at: null, revoked_at: null, stale: true, sent_at: sent },
      { staff_member_id: "d", sent_via: "twilio", first_opened_at: null, revoked_at: sent, sent_at: sent },
    ],
  )
  assert.deepEqual(states, { a: "seen", b: "sent", c: "stale" })
})
