// Layer-2 self-test: chef_change_notices on this side (lib/chef-notices.ts,
// order-flow rebuild 2026-11-11). The invoice app texts the chef what changed
// and files a row; here his "1" stamps acked_at, a notice two hours old with no
// "1" is listed, and one still open three hours before the party phones the
// chef himself (since 2026-12-12 - it rang the owner's App before; the owner:
// 「以后给师傅打电话 不要给我打」). No test places a real call: the call is
// stood in for, or Twilio's endpoint is. The table arrives with the invoice
// app's deploy: until then every read is empty and every write a no-op, which
// is tested too.
// A notice whose text never went out (no sms_sid, summary 【短信没发出去：…】) is
// its own case: he has not been told until it reaches him some other way - the
// second half of this file. Since 2026-11-13 his one link was brought up to date
// in place and still opens; from 11-11 to 11-13 the link it carried replaced his
// old one, so he held no sheet. Rows of both kinds are tested.
//   npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  CHEF_NOTICE_WHY,
  LIVE_PARTY_RING_HOURS_PT,
  callChefPhone,
  isAlarm,
  isChefNoticeAlarm,
  isLivePartyAlarm,
  requestCallback,
  spokenTwiml,
  withinRingHours,
  type ChefCallOutcome,
} from "../lib/callback-ring"
import {
  FAILED_SEND_MARK,
  NOTICE_LOOKBACK_MS,
  RESEND_MARGIN_MS,
  ackNotices,
  ackNoticesFromPhone,
  SHEETLESS_LOOKBACK_MS,
  failedSendAlarmText,
  failedSendCallText,
  failedSendState,
  groupFailedSends,
  groupNotices,
  isFailedSend,
  loadNoticeBoard,
  loadOpenNoticeGroups,
  loadOpenNotices,
  loadSheetless,
  noticeAlarmText,
  noticeAt,
  noticeCallText,
  noticeState,
  noticeSummary,
  onStaffText,
  openedSinceNotice,
  ringUnackedNotices,
  sheetReachedSince,
  sheetlessAlarmText,
  sheetlessCallText,
  spokenWhenZh,
  type ChefNotice,
  type SentLink,
} from "../lib/chef-notices"
import { fakeSupabase, type Row } from "./fixtures/fake-supabase"

const ORDER_ID = "00000000-0000-4000-8000-0000000000a1"
const LEAD_ID = "00000000-0000-4000-8000-0000000000c1"
const GARY = "00000000-0000-4000-8000-0000000000b2"
const BLU = "00000000-0000-4000-8000-0000000000b1"
// The party: 5:30 PM Pacific on Nov 14 2030, stored as 17:30+00; really 2030-11-15T01:30Z.
const ORDER = { id: ORDER_ID, order_no: "RH-20301105-0001", customer_name: "Joyce Lin", customer_phone: "+16265550100", event_start: "2030-11-14T17:30:00+00:00", event_address: "12 Test Way, Irvine, CA 92602", order_status: "active", source_metadata: { lead_id: LEAD_ID } }
const START = Date.parse("2030-11-15T01:30:00Z")
const H = 3600_000
const notice = (id: string, sentAt: number, over: Partial<ChefNotice> = {}): ChefNotice => ({ id, order_id: ORDER_ID, staff_member_id: GARY, summary: "8 位加餐具", sent_at: new Date(sentAt).toISOString(), acked_at: null, ...over })
const group = (sentAt: number) => groupNotices([notice("n1", sentAt)])[0]

// The numbers a call may go to: Gary's and Blu's own. The customer's (ORDER.customer_phone) never.
const GARY_E164 = "+16265550102"
const BLU_E164 = "+16265550101"

function world(notices: Row[], over: { missing?: boolean; marks?: Row[]; order?: Row; assignments?: Row[]; links?: Row[]; noLinksTable?: boolean; events?: Row[]; staff?: Row[] } = {}) {
  return fakeSupabase(
    {
      ...(over.missing ? {} : { chef_change_notices: notices }),
      ...(over.noLinksTable ? {} : { chef_sheet_links: over.links ?? [] }),
      orders: [{ ...ORDER, ...over.order }],
      // Gary and Blu are both on the party unless a test takes one off.
      order_staff_assignments: over.assignments ?? [
        { id: "as1", order_id: ORDER_ID, staff_member_id: GARY, assignment_status: "confirmed" },
        { id: "as2", order_id: ORDER_ID, staff_member_id: BLU, assignment_status: "confirmed" },
      ],
      staff_members: over.staff ?? [
        { id: GARY, display_name: "Gary", full_name: null, phone: "6265550102", role: "chef" },
        { id: BLU, display_name: "Blu", full_name: null, phone: "(626) 555-0101", role: "chef" },
      ],
      order_events: over.events ?? [],
      lead_watch_notified: over.marks ?? [],
    },
    { missing: [...(over.missing ? ["chef_change_notices"] : []), ...(over.noLinksTable ? ["chef_sheet_links"] : [])] },
  )
}

test("state · two hours without a 1 puts it on the list; before that it is nobody's business yet", () => {
  const sent = START - 40 * H
  assert.deepEqual(noticeState(group(sent), ORDER, sent + 119 * 60_000), { show: false, urgent: false, waitedMinutes: 119, hoursToParty: 38 })
  const two = noticeState(group(sent), ORDER, sent + 2 * H)
  assert.equal(two.show, true)
  assert.equal(two.urgent, false)
  assert.equal(two.waitedMinutes, 120)
})

test("state · three hours before the party it is urgent - by the Pacific clock", () => {
  const sent = START - 10 * H
  assert.equal(noticeState(group(sent), ORDER, START - 3 * H - 60_000).urgent, false)
  const at3 = noticeState(group(sent), ORDER, START - 3 * H)
  assert.deepEqual([at3.show, at3.urgent, at3.hoursToParty], [true, true, 3])
  // Read as real UTC the column would say the party is at 17:30Z: three hours before that is 14:30Z,
  // which is in fact eleven hours before the party. Not urgent then.
  assert.equal(noticeState(group(sent), ORDER, Date.parse("2030-11-14T14:30:00Z")).urgent, false)
})

test("state · a notice that just went out gets fifteen minutes before anyone is rung", () => {
  const sent = START - 2 * H
  assert.deepEqual(noticeState(group(sent), ORDER, sent + 14 * 60_000), { show: false, urgent: false, waitedMinutes: 14, hoursToParty: 1.8 })
  const after = noticeState(group(sent), ORDER, sent + 15 * 60_000)
  assert.deepEqual([after.show, after.urgent], [true, true])
})

test("state · a cancelled order or a party an hour in is nobody's to chase; no date means only the two-hour rule", () => {
  const sent = START - 10 * H
  assert.equal(noticeState(group(sent), { ...ORDER, order_status: "cancelled" }, START - H).show, false)
  assert.equal(noticeState(group(sent), ORDER, START + 61 * 60_000).show, false)
  assert.equal(noticeState(group(sent), ORDER, START + 30 * 60_000).urgent, true, "the first hour of the party still shows")
  assert.equal(noticeState(group(sent), null, START - H).show, false)
  const hold = noticeState(group(sent), { ...ORDER, event_start: null }, sent + 3 * H)
  assert.deepEqual([hold.show, hold.urgent, hold.hoursToParty], [true, false, null])
})

test("grouping · three saves for one chef on one party are one line, with each change once", () => {
  const sent = START - 30 * H
  const groups = groupNotices([notice("n1", sent), notice("n2", sent + H, { summary: "Makiko 加龙虾尾" }), notice("n3", sent + 2 * H), notice("n4", sent, { staff_member_id: BLU })])
  assert.equal(groups.length, 2)
  const g = groups.find((x) => x.staffId === GARY)!
  assert.equal(g.notices.length, 3)
  assert.equal(g.oldestSentAt, new Date(sent).toISOString())
  assert.equal(noticeSummary(g), "8 位加餐具；Makiko 加龙虾尾")
})

test("no table yet · reads are empty and a confirmation is a no-op, nothing throws", async () => {
  const db = world([], { missing: true })
  assert.deepEqual(await loadOpenNotices(db as never), [])
  assert.deepEqual(await ackNoticesFromPhone(db as never, "+16265550102"), { acked: 0, orderIds: [], staffIds: [GARY] })
  assert.deepEqual(await ringUnackedNotices(db as never, START - H), [])
  assert.deepEqual(db.writes, [])
})

test("open notices · only unconfirmed ones that were actually sent", async () => {
  const sent = START - 5 * H
  const db = world([notice("n1", sent), notice("n2", sent, { acked_at: new Date(sent + 60_000).toISOString() }), { ...notice("n3", sent), sent_at: null }])
  assert.deepEqual((await loadOpenNotices(db as never)).map((n) => n.id), ["n1"])
})

test("open notices · a chef taken off the party has nothing left to confirm: not listed, never called", async () => {
  const sent = START - 20 * H
  const off = [{ id: "as1", order_id: ORDER_ID, staff_member_id: GARY, assignment_status: "cancelled" }, { id: "as2", order_id: ORDER_ID, staff_member_id: BLU, assignment_status: "confirmed" }]
  const db = world([notice("n1", sent), notice("n2", sent, { staff_member_id: BLU })], { assignments: off })
  assert.deepEqual((await loadOpenNoticeGroups(db as never)).map((g) => g.staffId), [BLU])
  const { calls, call } = caller()
  const out = await ringUnackedNotices(db as never, START - 2 * H, { call })
  assert.deepEqual(out.map((r) => r.chef), ["Blu"])
  assert.deepEqual(calls.map((c) => c.to), [BLU_E164])
})

test("the chef's 1 · confirms everything he has open, leaves a line on the order, touches nobody else", async () => {
  const sent = START - 5 * H
  const db = world([notice("n1", sent), notice("n2", sent + H), notice("n3", sent, { staff_member_id: BLU })])
  const out = await ackNoticesFromPhone(db as never, "+1 (626) 555-0102", START - 4 * H)
  assert.deepEqual(out, { acked: 2, orderIds: [ORDER_ID], staffIds: [GARY] })
  const rows = db.tables.chef_change_notices
  assert.deepEqual(rows.map((r) => [r.id, r.acked_at]), [["n1", new Date(START - 4 * H).toISOString()], ["n2", new Date(START - 4 * H).toISOString()], ["n3", null]])
  assert.deepEqual(db.tables.order_events.map((e) => [e.action, e.actor, (e.metadata as Row).notice_id]), [["chef_change_acked", "chef_sms", "n1"], ["chef_change_acked", "chef_sms", "n2"]])
  // A second 1 has nothing left to confirm.
  assert.equal((await ackNoticesFromPhone(db as never, "6265550102")).acked, 0)
})

test("the chef's 1 · a number that is not staff confirms nothing", async () => {
  const db = world([notice("n1", START - 5 * H)])
  assert.deepEqual(await ackNoticesFromPhone(db as never, "+19095550199"), { acked: 0, orderIds: [], staffIds: [] })
  assert.deepEqual(db.writes, [])
})

test("the SMS webhook · a 1 from a staff number confirms; 好的, a question or a photo write nothing", async () => {
  const sent = START - 5 * H
  const db = world([notice("n1", sent)])
  for (const [body, media, kind] of [["好的", 0, "ack"], ["这场要带桌子吗", 0, "message"], ["1", 1, "message"], ["11", 0, "message"]] as const) {
    assert.deepEqual(await onStaffText(db as never, { from: "+16265550102", body, media }), { kind, acked: 0, orderIds: [] }, body)
  }
  assert.deepEqual(db.writes, [], "nothing but a 1 touches the database")
  assert.deepEqual(await onStaffText(db as never, { from: "+16265550102", body: " 1 ", media: 0, now: START - 4 * H }), { kind: "confirm", acked: 1, orderIds: [ORDER_ID] })
  assert.equal(db.tables.chef_change_notices[0].acked_at, new Date(START - 4 * H).toISOString())
  // No notice open, or no table at all: still a confirm, nothing to stamp, no throw.
  assert.deepEqual(await onStaffText(db as never, { from: "+16265550102", body: "1", media: 0 }), { kind: "confirm", acked: 0, orderIds: [] })
  assert.deepEqual(await onStaffText(world([], { missing: true }) as never, { from: "+16265550102", body: "1", media: 0 }), { kind: "confirm", acked: 0, orderIds: [] })
})

test("confirmed by hand · one party only when an order is named", async () => {
  const other = "00000000-0000-4000-8000-0000000000a9"
  const db = world([notice("n1", START - 5 * H), notice("n2", START - 5 * H, { order_id: other })])
  const out = await ackNotices(db as never, { staffIds: [GARY], orderId: other, via: "manual:Darrien" })
  assert.deepEqual([out.acked, out.orderIds], [1, [other]])
  assert.deepEqual(db.tables.chef_change_notices.map((r) => Boolean(r.acked_at)), [false, true])
  assert.equal(db.tables.order_events[0].actor, "manual:Darrien")
})

test("the sweep's why · its wording, and that the callback ring still reads it as an alarm", () => {
  const why = noticeAlarmText("Gary", ORDER)
  assert.equal(why, "师傅未确认：Gary 还没确认 11月14日下午5:30 Irvine（Joyce）那场的改动，派对不到 3 小时就开始。")
  assert.equal(why.startsWith(CHEF_NOTICE_WHY), true)
  assert.equal(isChefNoticeAlarm(why), true)
  assert.equal(isAlarm(why), true)
  assert.equal(isLivePartyAlarm(why), false)
  assert.equal(isChefNoticeAlarm("I'm driving, call me"), false)
  assert.equal(isAlarm("现场：上菜慢"), true)
  // An alarm keeps the live-party hours: a lunch party's three-hour mark can be 7 AM.
  assert.equal(withinRingHours(Date.parse("2030-11-14T15:30:00Z"), LIVE_PARTY_RING_HOURS_PT), true) // 07:30 PST
  assert.equal(withinRingHours(Date.parse("2030-11-14T15:30:00Z")), false)
})

test("the old alarm · one opened before 12-12 never rings the owner again; a customer asking for a call on that lead gets a request of their own", async () => {
  // No Twilio here: the request is recorded and the ring itself is skipped (not configured, or outside ring hours).
  const saved = { sid: process.env.TWILIO_ACCOUNT_SID, token: process.env.TWILIO_AUTH_TOKEN }
  delete process.env.TWILIO_ACCOUNT_SID
  delete process.env.TWILIO_AUTH_TOKEN
  try {
    const db = fakeSupabase({ lead_touchpoints: [] })
    const alarm = { leadId: LEAD_ID, phone: "6265550102", name: "Gary", why: noticeAlarmText("Gary", ORDER), source: "chef_notice:n1" }
    const customer = { leadId: LEAD_ID, phone: "+16265550100", name: "Joyce", why: "Can you call me please?", source: "sms" }
    assert.deepEqual(await requestCallback(db as never, alarm), { rang: false, skipped: "chef_called_instead" })
    await requestCallback(db as never, customer)
    const requests = () => db.tables.lead_touchpoints.filter((t) => t.touchpoint_type === "callback_request").map((t) => (t.raw_payload_json as Row).why)
    assert.deepEqual(requests(), [alarm.why, customer.why], "not folded into the alarm")
    // The same customer asking again within half an hour is still one request, as before.
    await requestCallback(db as never, { ...customer, why: "call me" })
    assert.equal(requests().length, 2)
  } finally {
    if (saved.sid !== undefined) process.env.TWILIO_ACCOUNT_SID = saved.sid
    if (saved.token !== undefined) process.env.TWILIO_AUTH_TOKEN = saved.token
  }
})

// Stands in for the call to Twilio (lib/callback-ring.ts callChefPhone): records whom and what, answers `outcome`.
function caller(outcome: ChefCallOutcome = { called: true, callSid: "CA1" }) {
  const calls: Array<{ to: string; text: string }> = []
  return { calls, call: async (input: { to: string; text: string }) => (calls.push(input), outcome) }
}

test("ring · three hours out, unconfirmed: the chef's own phone is called once for that party - never the customer's, never the owner's App", async () => {
  const sent = START - 20 * H
  const now = START - 2.5 * H
  const db = world([notice("n1", sent), notice("n2", sent + H)])
  const { calls, call } = caller()
  const out = await ringUnackedNotices(db as never, now, { call })
  assert.deepEqual(calls, [{ to: GARY_E164, text: noticeCallText(ORDER, now) }])
  assert.notEqual(calls[0].to, ORDER.customer_phone)
  assert.deepEqual(
    out.map((r) => [r.chef, r.via, r.called, r.rang, r.callSid, r.to, r.notices, r.why, r.text]),
    [["Gary", "chef_call", true, false, "CA1", GARY_E164, ["n1", "n2"], noticeAlarmText("Gary", ORDER), noticeCallText(ORDER, now)]],
  )
  // Nothing on the order's lead (no callback request, so nothing for the owner's App to ring): only the once-only marks.
  assert.deepEqual(db.writes.map((w) => [w.table, w.op]), [["lead_watch_notified", "upsert"]])
  assert.deepEqual(db.tables.lead_watch_notified.map((m) => [m.key, m.kind]), [["cn:ring:n1", "cn"], ["cn:ring:n2", "cn"]])
  // The next sweep ten minutes later does not call again.
  const again = caller()
  assert.deepEqual(await ringUnackedNotices(db as never, START - 2.3 * H, { call: again.call }), [])
  assert.equal(again.calls.length, 0)
})

test("ring · a new change after he was called calls again; a confirmed one never does", async () => {
  const db = world([notice("n1", START - 20 * H), notice("n2", START - 2 * H)], { marks: [{ key: "cn:ring:n1", kind: "cn", notified_at: new Date(START - 3 * H).toISOString() }] })
  const { calls, call } = caller()
  const out = await ringUnackedNotices(db as never, START - 1.5 * H, { call })
  assert.deepEqual(out.map((r) => r.notices), [["n2"]])
  assert.equal(calls.length, 1)
  await ackNoticesFromPhone(db as never, "6265550102", START - 1.4 * H)
  const later = caller()
  assert.deepEqual(await ringUnackedNotices(db as never, START - 1.2 * H, { call: later.call }), [])
  assert.equal(later.calls.length, 0)
})

test("ring · not before three hours, not inside the first fifteen minutes, not once the party has started", async () => {
  const db = world([notice("n1", START - 20 * H)])
  const { calls, call } = caller()
  assert.deepEqual(await ringUnackedNotices(db as never, START - 3 * H - 60_000, { call }), [])
  assert.deepEqual(await ringUnackedNotices(db as never, START + 5 * 60_000, { call }), [])
  const fresh = world([notice("n1", START - 2 * H)])
  assert.deepEqual(await ringUnackedNotices(fresh as never, START - 2 * H + 10 * 60_000, { call }), [])
  assert.equal(calls.length, 0)
})

test("ring · a dry run plans the same call - whom, what he hears - and calls nobody, writes nothing", async () => {
  const db = world([notice("n1", START - 20 * H)])
  const now = START - 2 * H
  const { calls, call } = caller()
  const plan = await ringUnackedNotices(db as never, now, { dryRun: true, call })
  assert.deepEqual(plan, [
    {
      orderId: ORDER_ID,
      orderNo: ORDER.order_no,
      staffId: GARY,
      chef: "Gary",
      why: noticeAlarmText("Gary", ORDER),
      notices: ["n1"],
      via: "chef_call",
      rang: false,
      called: false,
      to: GARY_E164,
      text: noticeCallText(ORDER, now),
      dryRun: true,
    },
  ])
  assert.equal(calls.length, 0)
  assert.deepEqual(db.writes, [])
  // It left no mark behind: the real sweep after it calls.
  const out = await ringUnackedNotices(db as never, now, { call })
  assert.deepEqual(out.map((r) => [r.called, r.dryRun]), [[true, undefined]])
  assert.deepEqual(calls.map((c) => c.to), [GARY_E164])
})

test("ring · an order with no lead is called all the same: the lead is not needed any more", async () => {
  const db = world([notice("n1", START - 20 * H)], { order: { source_metadata: {} } })
  const { calls, call } = caller()
  const out = await ringUnackedNotices(db as never, START - 2 * H, { call })
  assert.deepEqual(out.map((r) => [r.called, r.skipped]), [[true, undefined]])
  assert.deepEqual(calls.map((c) => c.to), [GARY_E164])
})

test("ring · never the customer's number: a chef with no usable phone is skipped (no_chef_phone), nothing marked; once his number is on file he is called", async () => {
  const noPhones = [
    { id: GARY, display_name: "Gary", full_name: null, phone: null, role: "chef" },
    { id: BLU, display_name: "Blu", full_name: null, phone: "ask Blu", role: "chef" },
  ]
  const db = world([notice("n1", START - 20 * H), notice("n2", START - 20 * H, { staff_member_id: BLU })], { staff: noPhones })
  const { calls, call } = caller()
  const out = await ringUnackedNotices(db as never, START - 2 * H, { call })
  assert.deepEqual(out.map((r) => [r.chef, r.called, r.skipped, r.to]), [["Gary", false, "no_chef_phone", undefined], ["Blu", false, "no_chef_phone", undefined]])
  assert.equal(calls.length, 0, "the order carries the customer's phone; it is not a stand-in")
  assert.deepEqual(db.writes, [], "not marked: a later sweep tries again")
  db.tables.staff_members[0].phone = "626-555-0102"
  const later = await ringUnackedNotices(db as never, START - 1.8 * H, { call })
  assert.deepEqual(later.map((r) => [r.chef, r.called, r.skipped]), [["Gary", true, undefined], ["Blu", false, "no_chef_phone"]])
  assert.deepEqual(calls.map((c) => c.to), [GARY_E164])
})

test("ring · 7 AM to midnight Pacific only: before 7 nobody is called and nothing is marked; the first sweep after 7 calls", async () => {
  // An 8 AM party: its three-hour mark is 5 AM. 8:00 PST on Nov 14 2030 is 16:00Z.
  const order = { ...ORDER, event_start: "2030-11-14T08:00:00+00:00" }
  const start8 = Date.parse("2030-11-14T16:00:00Z")
  const db = world([notice("n1", start8 - 20 * H)], { order: { event_start: order.event_start } })
  const { calls, call } = caller()
  const at6 = start8 - 2 * H
  assert.equal(withinRingHours(at6, LIVE_PARTY_RING_HOURS_PT), false)
  const early = await ringUnackedNotices(db as never, at6, { call })
  assert.deepEqual(early.map((r) => [r.called, r.skipped, r.to, r.text]), [[false, "quiet_hours", GARY_E164, noticeCallText(order, at6)]])
  assert.equal(calls.length, 0)
  assert.deepEqual(db.writes, [], "no marks: a later sweep calls")
  // A dry run at that hour says the same.
  assert.deepEqual((await ringUnackedNotices(db as never, at6, { dryRun: true, call })).map((r) => [r.skipped, r.dryRun]), [["quiet_hours", true]])
  const at7 = start8 - H
  const out = await ringUnackedNotices(db as never, at7, { call })
  assert.deepEqual(out.map((r) => [r.called, r.skipped]), [[true, undefined]])
  assert.deepEqual(calls, [{ to: GARY_E164, text: "Real Hibachi 提醒：今天上午8点 Irvine 那场单子改了，请看短信里的改单通知，看完回 1。" }])
  assert.deepEqual(db.tables.lead_watch_notified.map((m) => m.key), ["cn:ring:n1"])
})

test("ring · a call Twilio did not take is not marked: the next sweep tries again; once one is taken, marked, and that is the last", async () => {
  const db = world([notice("n1", START - 20 * H)])
  const refused = caller({ called: false, error: "twilio 21215: Account not authorized to call +16265550102" })
  const first = await ringUnackedNotices(db as never, START - 2.5 * H, { call: refused.call })
  assert.deepEqual(first.map((r) => [r.called, r.rang, r.error]), [[false, false, "twilio 21215: Account not authorized to call +16265550102"]])
  assert.equal(refused.calls.length, 1)
  assert.deepEqual(db.writes, [], "nobody's phone rang, so nothing is marked")
  const unconfigured = caller({ called: false, skipped: "twilio_not_configured" })
  assert.deepEqual((await ringUnackedNotices(db as never, START - 2.4 * H, { call: unconfigured.call })).map((r) => [r.called, r.skipped]), [[false, "twilio_not_configured"]])
  assert.deepEqual(db.writes, [])
  const ok = caller()
  assert.deepEqual((await ringUnackedNotices(db as never, START - 2.3 * H, { call: ok.call })).map((r) => [r.called, r.callSid]), [[true, "CA1"]])
  assert.deepEqual(db.tables.lead_watch_notified.map((m) => m.key), ["cn:ring:n1"])
  const after = caller()
  assert.deepEqual(await ringUnackedNotices(db as never, START - 2.2 * H, { call: after.call }), [])
  assert.equal(after.calls.length, 0)
})

test("the call · what he hears: three variants, short, no brackets, the day and the time in words, the town as written", () => {
  const now = START - 2.5 * H // 3:00 PM Pacific, Nov 14 2030; the party is at 5:30 PM in Irvine
  assert.equal(noticeCallText(ORDER, now), "Real Hibachi 提醒：今天下午5点半 Irvine 那场单子改了，请看短信里的改单通知，看完回 1。")
  assert.equal(failedSendCallText(ORDER, now, true), "Real Hibachi 提醒：今天下午5点半 Irvine 那场单子改了，改单短信没发到你手机。请打开之前那条备料单链接，改动在最上面，看完回 1。")
  assert.equal(sheetlessCallText(ORDER, now), "Real Hibachi 提醒：今天下午5点半 Irvine 那场的备料单短信没发到你手机。请给这个号码回个短信，我们重新发给你。")
  assert.equal(failedSendCallText(ORDER, now), sheetlessCallText(ORDER, now), "no sheet he can open: the same words")
  for (const text of [noticeCallText(ORDER, now), failedSendCallText(ORDER, now, true), sheetlessCallText(ORDER, now)]) {
    assert.equal(/[()（）]/.test(text), false, text)
    assert.equal(text.includes("Joyce"), false, "no customer name")
  }
  // The owner's examples: a 6 PM party in Glendora, today or the next day by the Pacific calendar; 4:30 PM.
  const glendora = { ...ORDER, event_start: "2030-12-12T18:00:00+00:00", event_address: "456 E Foothill Blvd, Glendora, CA 91741" }
  const dec12 = Date.parse("2030-12-12T23:00:00Z") // 3:00 PM PST, Dec 12
  assert.equal(noticeCallText(glendora, dec12), "Real Hibachi 提醒：今天晚上6点 Glendora 那场单子改了，请看短信里的改单通知，看完回 1。")
  assert.equal(noticeCallText({ ...glendora, event_start: "2030-12-13T18:00:00+00:00" }, dec12), "Real Hibachi 提醒：12月13号晚上6点 Glendora 那场单子改了，请看短信里的改单通知，看完回 1。")
  assert.equal(spokenWhenZh({ event_start: "2030-12-12T16:30:00+00:00" }, dec12), "今天下午4点半")
  // Late in the evening the day is the Pacific one, not UTC's: 11 PM on the 12th is already the 13th in UTC.
  const lateDec12 = Date.parse("2030-12-13T07:00:00Z") // 11:00 PM PST, Dec 12
  assert.equal(spokenWhenZh({ event_start: "2030-12-13T00:30:00+00:00" }, lateDec12), "12月13号凌晨12点半")
  assert.equal(spokenWhenZh({ event_start: "2030-12-12T23:45:00+00:00" }, lateDec12), "今天晚上11点45分")
  assert.equal(spokenWhenZh({ event_start: "2030-12-12T12:00:00+00:00" }, dec12), "今天中午12点")
  assert.equal(spokenWhenZh({ event_start: "2030-12-12T10:05:00+00:00" }, dec12), "今天上午10点05分")
  // The time still to be confirmed: the day alone. No date at all: nothing.
  assert.equal(noticeCallText({ ...glendora, source_metadata: { event_time_tbd: true } }, dec12), "Real Hibachi 提醒：今天 Glendora 那场单子改了，请看短信里的改单通知，看完回 1。")
  assert.equal(spokenWhenZh({ event_start: null }, dec12), "")
  // No town in the address: the time alone, no stray space.
  assert.equal(noticeCallText({ ...glendora, event_address: null }, dec12), "Real Hibachi 提醒：今天晚上6点那场单子改了，请看短信里的改单通知，看完回 1。")
})

test("the call · Mandarin (Polly Zhiyu, cmn-CN), said twice with a pause, escaped; his number, from the 213 line, 30 seconds - against a stand-in Twilio", async () => {
  const said = '<Say language="cmn-CN" voice="Polly.Zhiyu">A &amp; B &lt;C&gt;</Say>'
  assert.equal(spokenTwiml("A & B <C>"), `<Response>${said}<Pause length="1"/>${said}</Response>`)
  const OURS = "+12135550100"
  const saved = { fetch: globalThis.fetch, sid: process.env.TWILIO_ACCOUNT_SID, token: process.env.TWILIO_AUTH_TOKEN, caller: process.env.TWILIO_CALLER_ID }
  const sent: Array<{ url: string; method: string; body: URLSearchParams; auth: string }> = []
  let reply: () => Response = () => new Response(JSON.stringify({ sid: "CAtest", status: "queued" }), { status: 201, headers: { "content-type": "application/json" } })
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (!url.startsWith("https://api.twilio.com/")) throw new Error(`unexpected request ${url}`)
    sent.push({ url, method: String(init?.method), body: new URLSearchParams(String(init?.body)), auth: String((init?.headers as Record<string, string> | undefined)?.Authorization ?? "") })
    return reply()
  }) as typeof fetch
  try {
    delete process.env.TWILIO_ACCOUNT_SID
    delete process.env.TWILIO_AUTH_TOKEN
    delete process.env.TWILIO_CALLER_ID
    const text = noticeCallText(ORDER, START - 2.5 * H)
    assert.deepEqual(await callChefPhone({ to: "6265550102", text }), { called: false, skipped: "twilio_not_configured" })
    process.env.TWILIO_ACCOUNT_SID = "ACtest"
    process.env.TWILIO_AUTH_TOKEN = "test"
    process.env.TWILIO_CALLER_ID = OURS
    assert.deepEqual(await callChefPhone({ to: "", text }), { called: false, skipped: "no_phone" })
    assert.equal(sent.length, 0)
    assert.deepEqual(await callChefPhone({ to: "(626) 555-0102", text }), { called: true, callSid: "CAtest" })
    assert.equal(sent.length, 1)
    assert.equal(sent[0].url, "https://api.twilio.com/2010-04-01/Accounts/ACtest/Calls.json")
    assert.equal(sent[0].method, "POST")
    assert.equal(sent[0].auth, `Basic ${Buffer.from("ACtest:test").toString("base64")}`)
    assert.deepEqual(Object.fromEntries(sent[0].body), { To: GARY_E164, From: OURS, Twiml: spokenTwiml(text), Timeout: "30" })
    assert.equal(sent[0].body.get("Twiml")!.split(text).length - 1, 2, "the message, twice")
    // Twilio refuses it: nobody's phone rang, and the reason comes back.
    reply = () => new Response(JSON.stringify({ code: 21215, message: "Account not authorized to call +16265550102" }), { status: 400, headers: { "content-type": "application/json" } })
    assert.deepEqual(await callChefPhone({ to: GARY_E164, text }), { called: false, error: "twilio 21215: Account not authorized to call +16265550102" })
    reply = () => {
      throw new Error("network down")
    }
    assert.deepEqual(await callChefPhone({ to: GARY_E164, text }), { called: false, error: "network down" })
  } finally {
    globalThis.fetch = saved.fetch
    for (const [k, v] of [["TWILIO_ACCOUNT_SID", saved.sid], ["TWILIO_AUTH_TOKEN", saved.token], ["TWILIO_CALLER_ID", saved.caller]] as const) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
})

// ---- a change text that never went out ---------------------------------------------
// Card A's contract (2026-11-11): the row has no sms_sid and its summary opens with
// 【短信没发出去：. From 11-11 to 11-13 the new link was issued and the old one revoked
// before the text bounced, so that chef had no sheet he could open. Since 2026-11-13 the
// text is about his one link, brought up to date in place: when it bounces the link stays
// live, opens the order as it stands with the change on top, and keeps the sent_via /
// sent_at of the last text that did reach him - he just was not told.

const WHY_FAILED = "【短信没发出去：Twilio 21211 号码无效】8 位加餐具"
const failed = (id: string, at: number | null, over: Partial<ChefNotice> = {}): ChefNotice => ({ id, order_id: ORDER_ID, staff_member_id: GARY, summary: WHY_FAILED, sent_at: at === null ? null : new Date(at).toISOString(), acked_at: null, sms_sid: "", ...over })
const at = (ms: number) => new Date(ms).toISOString()
// A prep-sheet link row. From 11-11 to 11-13 every send was a new row with a new token and the one before got
// revoked_at; since 2026-11-13 a send updates the same row (sent_at moves on, last_opened_at is his newest open).
const link = (id: string, over: Partial<SentLink> & Row = {}): SentLink & Row => ({ id, token: `tok-${id}`, order_id: ORDER_ID, staff_member_id: GARY, sent_via: "twilio", sent_at: null, first_opened_at: null, revoked_at: null, stale: false, ...over })

test("failed send · what counts as one: no sms_sid and the summary card A writes", () => {
  assert.equal(WHY_FAILED.startsWith(FAILED_SEND_MARK), true)
  assert.equal(isFailedSend({ summary: WHY_FAILED, sms_sid: "" }), true)
  assert.equal(isFailedSend({ summary: WHY_FAILED, sms_sid: null }), true)
  assert.equal(isFailedSend({ summary: WHY_FAILED }), true)
  assert.equal(isFailedSend({ summary: `  ${WHY_FAILED}`, sms_sid: " " }), true)
  assert.equal(isFailedSend({ summary: WHY_FAILED, sms_sid: "SM0123" }), false, "a text with a Twilio id went out")
  assert.equal(isFailedSend({ summary: "8 位加餐具", sms_sid: "" }), false, "an empty sid alone is not card A's mark")
  assert.equal(isFailedSend({ summary: "8 位加餐具（上次【短信没发出去：…】）", sms_sid: "" }), false, "the mark opens the summary")
  assert.equal(isFailedSend({ summary: null, sms_sid: null }), false)
})

test("failed send · when it happened: sent_at, else the row's created_at, else unknown", () => {
  assert.equal(noticeAt({ sent_at: at(START - 5 * H), created_at: at(START - 6 * H) }), at(START - 5 * H))
  assert.equal(noticeAt({ sent_at: null, created_at: at(START - 6 * H) }), at(START - 6 * H))
  assert.equal(noticeAt({ sent_at: null }), null)
  assert.equal(noticeAt({ sent_at: "not a date", created_at: null }), null)
})

test("failed send · it is not a text waiting for a 1, and one chef on one party is one line", () => {
  const t = START - 30 * H
  const rows = [notice("n1", t - H), failed("f1", t), failed("f2", t + H), failed("f3", t, { staff_member_id: BLU })]
  assert.deepEqual(groupNotices(rows).map((g) => [g.staffId, g.notices.map((n) => n.id)]), [[GARY, ["n1"]]])
  const groups = groupFailedSends(rows)
  assert.deepEqual(groups.map((g) => [g.staffId, g.notices.map((n) => n.id), g.at]), [[GARY, ["f1", "f2"], at(t + H)], [BLU, ["f3"], at(t)]])
  assert.equal(noticeSummary(groups[0]), WHY_FAILED, "the reason and the change, once")
})

test("failed send · a later text that did go out to him on that party makes it history; an earlier one does not", () => {
  const t = START - 30 * H
  assert.deepEqual(groupFailedSends([failed("f1", t), notice("n2", t + H)]), [], "the later text carried a newer link")
  assert.deepEqual(groupFailedSends([notice("n0", t - H), failed("f1", t)]).map((g) => g.notices.map((n) => n.id)), [["f1"]])
  // Blu's text going out says nothing about Gary's.
  assert.deepEqual(groupFailedSends([failed("f1", t), notice("n2", t + H, { staff_member_id: BLU })]).map((g) => g.staffId), [GARY])
  // Two failures, a delivery between them: the second failure stands.
  assert.deepEqual(groupFailedSends([failed("f1", t), notice("n2", t + H), failed("f3", t + 2 * H)]).map((g) => g.notices.map((n) => n.id)), [["f3"]])
  // No time on the row: it cannot be placed against the other texts and is kept.
  assert.deepEqual(groupFailedSends([failed("f1", null), notice("n2", t + H)]).map((g) => [g.notices.map((n) => n.id), g.at]), [[["f1"], null]])
})

test("failed send · state: on the list from the moment it failed, urgent three hours out, same ends as any notice", () => {
  const t = START - 30 * H
  const g = { at: at(t) }
  assert.deepEqual(failedSendState(g, ORDER, t), { show: true, urgent: false, waitedMinutes: 0, hoursToParty: 30 }, "no two-hour wait")
  assert.deepEqual(failedSendState(g, ORDER, t + 40 * 60_000), { show: true, urgent: false, waitedMinutes: 40, hoursToParty: 29.3 })
  assert.equal(failedSendState(g, ORDER, START - 3 * H - 60_000).urgent, false)
  assert.equal(failedSendState(g, ORDER, START - 3 * H).urgent, true)
  // No grace either: there is nothing for him to read and answer.
  assert.deepEqual(failedSendState({ at: at(START - 2 * H) }, ORDER, START - 2 * H + 60_000), { show: true, urgent: true, waitedMinutes: 1, hoursToParty: 2 })
  assert.equal(failedSendState(g, { ...ORDER, order_status: "cancelled" }, START - H).show, false)
  assert.equal(failedSendState(g, ORDER, START + 61 * 60_000).show, false)
  assert.equal(failedSendState(g, ORDER, START + 30 * 60_000).show, true)
  assert.equal(failedSendState(g, null, START - H).show, false)
  assert.deepEqual(failedSendState(g, { ...ORDER, event_start: null }, t + H), { show: true, urgent: false, waitedMinutes: 60, hoursToParty: null })
  assert.deepEqual(failedSendState({ at: null }, ORDER, START - 10 * H), { show: true, urgent: false, waitedMinutes: 0, hoursToParty: 10 })
})

test("he holds a sheet again · (11-11 to 11-13) a re-send is a new link: what counts is the live one, sent after the failure", () => {
  const t = START - 30 * H
  const g = { orderId: ORDER_ID, staffId: GARY, at: at(t) }
  // Straight after the failure: his old link is revoked, the one the failed text carried is live and never arrived.
  const old = link("L1", { sent_at: at(t - 20 * H), first_opened_at: at(t - 19 * H), revoked_at: at(t) })
  const carried = link("L2", { sent_via: "failed", sent_at: at(t) })
  assert.equal(sheetReachedSince(g, [old, carried]), false)
  // The owner sends it again: L2 is revoked, L3 - another row, another token - is texted to him.
  const resent = link("L3", { sent_at: at(t + 10 * 60_000) })
  assert.notEqual(resent.token, carried.token)
  assert.equal(sheetReachedSince(g, [old, { ...carried, revoked_at: at(t + 10 * 60_000) }, resent]), true)
  assert.equal(sheetReachedSince(g, [link("L3", { sent_via: "manual", sent_at: at(t + 10 * 60_000) })]), true, "handed over by hand counts")
  // That re-send's own text bounces: he holds nothing again.
  assert.equal(sheetReachedSince(g, [link("L3", { sent_via: "failed", sent_at: at(t + 10 * 60_000) })]), false)
  // A re-send that worked, then one more whose text bounced: the one that worked is revoked now.
  assert.equal(sheetReachedSince(g, [{ ...resent, revoked_at: at(t + 20 * 60_000) }, link("L4", { sent_via: "failed", sent_at: at(t + 20 * 60_000) })]), false)
})

test("he holds a sheet again · the link the failed text carried is not its own cure, opening it is", () => {
  const t = START - 30 * H
  const g = { orderId: ORDER_ID, staffId: GARY, at: at(t) }
  // Should card A stamp that link as texted at about the moment the notice failed, it still did not arrive.
  assert.equal(sheetReachedSince(g, [link("L2", { sent_at: at(t + 5_000) })]), false)
  assert.equal(sheetReachedSince(g, [link("L2", { sent_at: at(t + RESEND_MARGIN_MS) })]), false)
  assert.equal(sheetReachedSince(g, [link("L2", { sent_at: at(t + RESEND_MARGIN_MS + 1_000) })]), true)
  // He opened the live link after the failure (someone passed him the URL): he has it.
  assert.equal(sheetReachedSince(g, [link("L2", { sent_via: "failed", sent_at: at(t), first_opened_at: at(t + 3 * 60_000) })]), true)
  // Opened before the failure, or opened on a link that has since been replaced: not in his hands.
  assert.equal(sheetReachedSince(g, [link("L2", { sent_via: "failed", first_opened_at: at(t - 60_000) })]), false)
  assert.equal(sheetReachedSince(g, [link("L1", { first_opened_at: at(t + 3 * 60_000), sent_at: at(t + 2 * 60_000), revoked_at: at(t + 5 * 60_000) })]), false)
  // Somebody else's sheet, or another party's, is not his.
  assert.equal(sheetReachedSince(g, [link("L9", { staff_member_id: BLU, sent_at: at(t + H) })]), false)
  assert.equal(sheetReachedSince(g, [link("L9", { order_id: "00000000-0000-4000-8000-0000000000a9", sent_at: at(t + H) })]), false)
  assert.equal(sheetReachedSince(g, []), false)
})

test("told since · (2026-11-13) one link re-sent in place: the same row, sent_at moved on - and an open counts by last_opened_at", () => {
  const t = START - 30 * H
  const g = { orderId: ORDER_ID, staffId: GARY, at: at(t) }
  // Sent and opened two days ago; this change text bounced and left the link as it was last sent to him.
  const L1 = link("L1", { sent_at: at(t - 40 * H), first_opened_at: at(t - 39 * H), last_opened_at: at(t - 39 * H) })
  assert.equal(sheetReachedSince(g, [L1]), false, "nothing has reached him since the failure")
  // The owner sends the sheet again: the same row and token, sent_at moved on.
  const resent: SentLink & Row = { ...L1, sent_at: at(t + 10 * 60_000) }
  assert.equal(resent.token, L1.token)
  assert.equal(sheetReachedSince(g, [resent]), true)
  assert.equal(sheetReachedSince(g, [{ ...resent, sent_via: "manual" }]), true, "handed over by hand counts")
  // That re-send bounced as well: the row says failed, nothing reached him.
  assert.equal(sheetReachedSince(g, [{ ...resent, sent_via: "failed" }]), false)
  // A re-send in the same minute as the failure is not told apart from the failed text: not counted.
  assert.equal(sheetReachedSince(g, [{ ...L1, sent_at: at(t + RESEND_MARGIN_MS) }]), false)
  // A later change text that went out moves sent_at the same way.
  assert.equal(sheetReachedSince(g, [{ ...L1, sent_at: at(t + 2 * H) }]), true)
  // He opened his link after the failure: the change is on top of his page.
  assert.equal(sheetReachedSince(g, [{ ...L1, last_opened_at: at(t + 3 * 60_000) }]), true)
  // first_opened_at stays his first open ever; an open before the failure is not this change.
  assert.equal(sheetReachedSince(g, [{ ...L1, last_opened_at: at(t - 2 * H) }]), false)
  assert.equal(sheetReachedSince(g, [{ ...L1, first_opened_at: at(t + 3 * 60_000), last_opened_at: null }]), true, "a row without last_opened_at goes by first_opened_at")
  // Taken off the party since (revoked), or somebody else's: not his.
  assert.equal(sheetReachedSince(g, [{ ...resent, revoked_at: at(t + H) }]), false)
  assert.equal(sheetReachedSince(g, [{ ...resent, staff_member_id: BLU }]), false)
})

test("he holds a sheet again · a failed row with no time on it goes by the live link alone", () => {
  const g = { orderId: ORDER_ID, staffId: GARY, at: null }
  assert.equal(sheetReachedSince(g, [link("L2", { sent_via: "failed" })]), false)
  assert.equal(sheetReachedSince(g, [link("L2", { sent_via: "failed", revoked_at: at(START - 9 * H) }), link("L3", { sent_at: at(START - 9 * H) })]), true)
  assert.equal(sheetReachedSince(g, [link("L2", { sent_via: "failed", first_opened_at: at(START - 9 * H) })]), true)
  assert.equal(sheetReachedSince(g, [link("L1", { sent_at: at(START - 20 * H), revoked_at: at(START - 10 * H) })]), false, "a revoked link is not held")
})

test("open notices · a failed row is kept without a sent_at; an unsent row that is not marked failed is not a notice yet", async () => {
  const t = START - 5 * H
  const db = world([failed("f1", null), failed("f2", t), { ...notice("n3", t), sent_at: null }, failed("f4", t, { acked_at: at(t + 60_000) })])
  assert.deepEqual((await loadOpenNotices(db as never)).map((n) => n.id).sort(), ["f1", "f2"])
})

test("open notices · only the last two weeks are read, oldest first: old unconfirmed rows do not pile onto every poll", async () => {
  const now = START - 5 * H
  const rows = [
    notice("recent", now - 2 * H),
    notice("ancient", now - NOTICE_LOOKBACK_MS - H),
    failed("cured-long-ago", now - NOTICE_LOOKBACK_MS - 24 * H),
    failed("today", now - H),
    notice("edge", now - NOTICE_LOOKBACK_MS),
    // No sent_at, dated by created_at only: the window applies to that as well.
    failed("undated-old", null, { created_at: at(now - NOTICE_LOOKBACK_MS - H) }),
    failed("undated-new", null, { created_at: at(now - 30 * 60_000) }),
    failed("no-time-at-all", null),
  ]
  assert.deepEqual((await loadOpenNotices(world(rows) as never, now)).map((n) => n.id), ["no-time-at-all", "edge", "recent", "today", "undated-new"])
  const board = await loadNoticeBoard(world(rows) as never, now)
  assert.deepEqual(board.waiting.map((g) => g.notices.map((n) => n.id)), [["edge", "recent"]])
  assert.deepEqual(board.failed.map((g) => [g.notices.map((n) => n.id), g.at]), [[["no-time-at-all", "today", "undated-new"], at(now - 30 * 60_000)]])
})

test("board · the failed send and the texts waiting for a 1 are read apart; a chef off the party is on neither", async () => {
  const t = START - 20 * H
  const rows = [notice("n1", t - H), failed("f1", t), notice("n2", t, { staff_member_id: BLU })]
  const board = await loadNoticeBoard(world(rows, { links: [link("L2", { sent_via: "failed", sent_at: at(t) })] }) as never)
  assert.deepEqual(board.waiting.map((g) => [g.staffId, g.notices.map((n) => n.id)]), [[GARY, ["n1"]], [BLU, ["n2"]]])
  assert.deepEqual(board.failed.map((g) => [g.staffId, g.notices.map((n) => n.id)]), [[GARY, ["f1"]]])
  const off = [{ id: "as1", order_id: ORDER_ID, staff_member_id: GARY, assignment_status: "cancelled" }, { id: "as2", order_id: ORDER_ID, staff_member_id: BLU, assignment_status: "confirmed" }]
  const after = await loadNoticeBoard(world(rows, { assignments: off }) as never)
  assert.deepEqual([after.waiting.map((g) => g.staffId), after.failed], [[BLU], []])
})

test("board · a change he opened after it was texted is seen: off the list, a \"1\" or not (owner 11-21)", async () => {
  const t = START - 20 * H
  const rows = [notice("n1", t - H), notice("n2", t, { staff_member_id: BLU })]
  const g = { orderId: ORDER_ID, staffId: GARY, newestSentAt: at(t - H) }
  // Opened before the text, or a revoked link opened after it: not seen.
  assert.equal(openedSinceNotice(g, [link("L1", { sent_at: at(t - 30 * H), first_opened_at: at(t - 29 * H), last_opened_at: at(t - 2 * H) })]), false)
  assert.equal(openedSinceNotice(g, [link("L1", { last_opened_at: at(t), revoked_at: at(t) })]), false)
  // Opened at or after the newest change text: seen.
  const opened = link("L1", { sent_at: at(t - 30 * H), first_opened_at: at(t - 29 * H), last_opened_at: at(t - H + 60_000) })
  assert.equal(openedSinceNotice(g, [opened]), true)
  assert.equal(openedSinceNotice({ ...g, newestSentAt: "not a time" }, [opened]), false)
  const board = await loadNoticeBoard(world(rows, { links: [opened] }) as never)
  assert.deepEqual(board.waiting.map((g2) => g2.staffId), [BLU], "Gary opened his sheet after the text; Blu did not")
})

test("board · a failed change text says whether his link still opens: in place since 11-13 yes, replaced before that no, unknown when unreadable", async () => {
  const t = START - 20 * H
  // 2026-11-13 on: his one link, sent and opened before the change, stays live and up to date.
  const inPlace = [link("L1", { sent_at: at(t - 20 * H), first_opened_at: at(t - 19 * H), last_opened_at: at(t - 19 * H) })]
  assert.deepEqual((await loadNoticeBoard(world([failed("f1", t)], { links: inPlace }) as never, t + 60_000)).failed.map((g) => [g.staffId, g.holdsSheet]), [[GARY, true]])
  // 11-11 to 11-13: the failed text's new link replaced his, and that one never arrived.
  const replaced = [link("L1", { sent_at: at(t - 20 * H), first_opened_at: at(t - 19 * H), revoked_at: at(t) }), link("L2", { sent_via: "failed", sent_at: at(t) })]
  assert.deepEqual((await loadNoticeBoard(world([failed("f1", t)], { links: replaced }) as never, t + 60_000)).failed.map((g) => g.holdsSheet), [false])
  // Links unreadable: the line stays, and nothing is claimed about them.
  assert.deepEqual((await loadNoticeBoard(world([failed("f1", t)], { noLinksTable: true }) as never, t + 60_000)).failed.map((g) => g.holdsSheet), [undefined])
  // He opened his link after the failure, or the owner sent it again on the same link: the line is gone.
  assert.deepEqual((await loadNoticeBoard(world([failed("f1", t)], { links: [{ ...inPlace[0], last_opened_at: at(t + 5 * 60_000) }] }) as never, t + 10 * 60_000)).failed, [])
  assert.deepEqual((await loadNoticeBoard(world([failed("f1", t)], { links: [{ ...inPlace[0], sent_at: at(t + 8 * 60_000) }] }) as never, t + 10 * 60_000)).failed, [])
})

test("board · sending the sheet again clears the failed send, though the link is a different row with a different token", async () => {
  const t = START - 20 * H
  const before = [link("L1", { sent_at: at(t - 20 * H), revoked_at: at(t) }), link("L2", { sent_via: "failed", sent_at: at(t) })]
  assert.equal((await loadNoticeBoard(world([failed("f1", t)], { links: before }) as never)).failed.length, 1)
  const after = [before[0], { ...before[1], revoked_at: at(t + 8 * 60_000) }, link("L3", { sent_at: at(t + 8 * 60_000) })]
  assert.deepEqual((await loadNoticeBoard(world([failed("f1", t)], { links: after }) as never)).failed, [])
  // The row is still unconfirmed in the table - nobody acked it, the sheet answered it.
  assert.equal((await loadOpenNotices(world([failed("f1", t)], { links: after }) as never)).length, 1)
  // When the links cannot be read the line stays: an extra line beats a missing one.
  assert.equal((await loadNoticeBoard(world([failed("f1", t)], { noLinksTable: true }) as never)).failed.length, 1)
})

test("the chef's 1 · does not confirm a text he never got; a later text that reached him covers it", async () => {
  const t = START - 5 * H
  // He answers 1 to the earlier text. The failed one came after it and he has not seen it.
  const db = world([notice("n1", t - H), failed("f1", t)])
  assert.deepEqual(await ackNoticesFromPhone(db as never, "6265550102", t + 60_000), { acked: 1, orderIds: [ORDER_ID], staffIds: [GARY] })
  assert.deepEqual(db.tables.chef_change_notices.map((r) => [r.id, Boolean(r.acked_at)]), [["n1", true], ["f1", false]])
  assert.equal((await loadNoticeBoard(db as never)).failed.length, 1, "still on the list")
  // A failed text followed by one that went out: his 1 answers the newer text, and with it the older change.
  const both = world([failed("f1", t), notice("n2", t + H)])
  assert.equal((await ackNoticesFromPhone(both as never, "6265550102", t + 2 * H)).acked, 2)
  assert.deepEqual(both.tables.chef_change_notices.map((r) => Boolean(r.acked_at)), [true, true])
  // Only a failed text open: his 1 (to something else) stamps nothing.
  const only = world([failed("f1", t)])
  assert.equal((await ackNoticesFromPhone(only as never, "6265550102", t + H)).acked, 0)
  assert.deepEqual(only.writes, [])
})

test("confirmed by hand · a person can vouch for a text that never went out (he got the sheet some other way)", async () => {
  const t = START - 5 * H
  const db = world([notice("n1", t - H), failed("f1", t), failed("f2", t, { staff_member_id: BLU })])
  const out = await ackNotices(db as never, { staffIds: [GARY], via: "manual:Darrien", includeFailed: true, now: t + H })
  assert.equal(out.acked, 2)
  assert.deepEqual(db.tables.chef_change_notices.map((r) => [r.id, Boolean(r.acked_at)]), [["n1", true], ["f1", true], ["f2", false]])
  assert.deepEqual((await loadNoticeBoard(db as never)).failed.map((g) => g.staffId), [BLU])
})

test("ring · a text that never went out, three hours before the party: his own words, once, with his other open texts", async () => {
  assert.equal(failedSendAlarmText("Gary", ORDER), "师傅未确认：Gary 没收到 11月14日下午5:30 Irvine（Joyce）那场的改单短信，手里没有能打开的备料单，派对不到 3 小时就开始。")
  assert.equal(isChefNoticeAlarm(failedSendAlarmText("Gary", ORDER)), true, "the report's why reads like the old alarm's")
  const db = world([notice("n1", START - 20 * H), failed("f1", START - 10 * H)], { links: [link("L2", { sent_via: "failed", sent_at: at(START - 10 * H) })] })
  const { calls, call } = caller()
  assert.deepEqual(await ringUnackedNotices(db as never, START - 3 * H - 60_000, { call }), [], "not before three hours")
  const now = START - 2.5 * H
  const out = await ringUnackedNotices(db as never, now, { call })
  assert.deepEqual(calls, [{ to: GARY_E164, text: failedSendCallText(ORDER, now) }], "one call for this chef and this party")
  assert.equal(calls[0].text, sheetlessCallText(ORDER, now), "no sheet he can open: text back and it is sent again")
  assert.deepEqual(out.map((r) => [r.chef, r.failedSend, r.called, r.rang, r.notices]), [["Gary", true, true, false, ["f1", "n1"]]])
  assert.deepEqual(db.tables.lead_watch_notified.map((m) => m.key).sort(), ["cn:ring:f1", "cn:ring:n1"])
  const again = caller()
  assert.deepEqual(await ringUnackedNotices(db as never, START - 2.3 * H, { call: again.call }), [])
  assert.equal(again.calls.length, 0)
})

test("ring · a failed change text on a link that still opens (2026-11-13): he was not told - he hears to open the link he has, three hours before the party", async () => {
  assert.equal(
    failedSendAlarmText("Gary", ORDER, true),
    "师傅未确认：Gary 没收到 11月14日下午5:30 Irvine（Joyce）那场的改单短信，还不知道改了什么（备料单链接能打开，改动在最上面），派对不到 3 小时就开始。",
  )
  assert.equal(isChefNoticeAlarm(failedSendAlarmText("Gary", ORDER, true)), true)
  assert.equal(failedSendAlarmText("Gary", ORDER, false), failedSendAlarmText("Gary", ORDER))
  const db = world([failed("f1", START - 10 * H)], { links: [link("L1", { sent_at: at(START - 40 * H), first_opened_at: at(START - 39 * H), last_opened_at: at(START - 39 * H) })] })
  const { calls, call } = caller()
  assert.deepEqual(await ringUnackedNotices(db as never, START - 3 * H - 60_000, { call }), [], "not before three hours")
  const now = START - 2.5 * H
  const out = await ringUnackedNotices(db as never, now, { call })
  assert.deepEqual(calls, [{ to: GARY_E164, text: failedSendCallText(ORDER, now, true) }])
  assert.deepEqual(out.map((r) => [r.chef, r.failedSend, r.called, r.why]), [["Gary", true, true, failedSendAlarmText("Gary", ORDER, true)]])
})

test("ring · a failure inside three hours calls on the next sweep, no fifteen-minute grace; a sheet sent again means no call", async () => {
  const t = START - 2 * H
  const links = [link("L2", { sent_via: "failed", sent_at: at(t) })]
  const { calls, call } = caller()
  const out = await ringUnackedNotices(world([failed("f1", t)], { links }) as never, t + 2 * 60_000, { call })
  assert.deepEqual(out.map((r) => [r.failedSend, r.called]), [[true, true]])
  assert.equal(calls.length, 1)
  const fixed = [{ ...links[0], revoked_at: at(t + 5 * 60_000) }, link("L3", { sent_at: at(t + 5 * 60_000) })]
  const none = caller()
  assert.deepEqual(await ringUnackedNotices(world([failed("f1", t)], { links: fixed }) as never, t + 10 * 60_000, { call: none.call }), [])
  assert.equal(none.calls.length, 0)
  // Dry run: planned with whom and what he would hear; nothing written, nobody called.
  const dry = world([failed("f1", t)], { links })
  const plan = await ringUnackedNotices(dry as never, t + 2 * 60_000, { dryRun: true, call: none.call })
  assert.deepEqual(plan.map((r) => [r.failedSend, r.dryRun, r.called, r.why, r.to, r.text]), [[true, true, false, failedSendAlarmText("Gary", ORDER), GARY_E164, failedSendCallText(ORDER, t + 2 * 60_000)]])
  assert.equal(none.calls.length, 0)
  assert.deepEqual(dry.writes, [])
})

// ---- a chef a sheet never reached (owner 2026-11-12, D-1112-01) --------------------------
// Reassigning sends the new chef his sheet at once; when that - or any sheet text to a chef on
// a coming party - does not get to him, he holds no sheet he can open, and it is listed the
// same way as a change text that never went out.

const LIVE_UNTIL = at(START + 6 * H)
const sentEvent = (linkId: string, error: string, when: number): Row => ({ id: `e-${linkId}`, order_id: ORDER_ID, action: "chef_sheet_sent", created_at: at(when), metadata: { link_id: linkId, staff_member_id: GARY, sms: { error } } })
const refusedEvent = (when: number, error = "备料单没发：菜单还空着。改好发票再发，或确认后 force 发。"): Row => ({ id: `r-${when}`, order_id: ORDER_ID, action: "chef_sheet_send_failed", created_at: at(when), metadata: { staff_member_id: GARY, staff_name: "Gary", error, code: "order_lint" } })

test("sheetless · a sheet text that bounced on a coming party: listed, with what Twilio said", async () => {
  const t = START - 20 * H
  const db = world([], { links: [link("L2", { sent_via: "failed", sent_at: at(t), expires_at: LIVE_UNTIL })], events: [sentEvent("L2", "Twilio 21211: invalid 'To' number", t)] })
  assert.deepEqual(await loadSheetless(db as never, t + 10 * 60_000), [{ orderId: ORDER_ID, staffId: GARY, at: at(t), reason: "Twilio 21211: invalid 'To' number", mark: "link:L2" }])
  // He opened it after all (someone passed him the URL), or it has expired: not listed.
  assert.deepEqual(await loadSheetless(world([], { links: [link("L2", { sent_via: "failed", sent_at: at(t), expires_at: LIVE_UNTIL, first_opened_at: at(t + H) })] }) as never, t + 2 * H), [])
  assert.deepEqual(await loadSheetless(world([], { links: [link("L2", { sent_via: "failed", sent_at: at(t), expires_at: at(t + H) })] }) as never, t + 2 * H), [])
  assert.deepEqual(db.writes, [])
})

test("sheetless · a send that made no link at all: listed from the order's timeline, with the reason", async () => {
  const t = START - 20 * H
  const out = await loadSheetless(world([], { links: [link("L1", { staff_member_id: BLU, first_opened_at: at(t - H) })], events: [refusedEvent(t)] }) as never, t + 60_000)
  assert.deepEqual(out, [{ orderId: ORDER_ID, staffId: GARY, at: at(t), reason: "备料单没发：菜单还空着。改好发票再发，或确认后 force 发。", mark: `send:${ORDER_ID}:${GARY}:${at(t)}` }])
  // A week on it is history.
  assert.deepEqual(await loadSheetless(world([], { events: [refusedEvent(t)] }) as never, t + SHEETLESS_LOOKBACK_MS + H), [])
})

test("sheetless · gone once he holds a sheet that reached him, is off the party, or holds a stale one (the change flow's)", async () => {
  const t = START - 20 * H
  // Sent again and it went through: the failed link was replaced (revoked), the new one is live.
  const resent = [link("L2", { sent_via: "failed", sent_at: at(t), expires_at: LIVE_UNTIL, revoked_at: at(t + H) }), link("L3", { sent_at: at(t + H), expires_at: LIVE_UNTIL })]
  assert.deepEqual(await loadSheetless(world([], { links: resent, events: [refusedEvent(t - H)] }) as never, t + 2 * H), [])
  const off = [{ id: "as1", order_id: ORDER_ID, staff_member_id: GARY, assignment_status: "cancelled" }]
  assert.deepEqual(await loadSheetless(world([], { assignments: off, events: [refusedEvent(t)] }) as never, t + H), [])
  // A helper's text bouncing is not a chef without a sheet: he works from the lead's (易非 has no phone on file).
  const helper = [{ id: "as1", order_id: ORDER_ID, staff_member_id: GARY, assignment_status: "confirmed", assignment_role: "assistant_chef" }]
  assert.deepEqual(await loadSheetless(world([], { assignments: helper, links: [link("L2", { sent_via: "failed", sent_at: at(t), expires_at: LIVE_UNTIL })] }) as never, t + H), [])
  assert.deepEqual(await loadSheetless(world([], { links: [link("L3", { stale: true, sent_at: at(t - H), expires_at: LIVE_UNTIL })], events: [refusedEvent(t)] }) as never, t + H), [])
})

test("board · a failed change text and the dead link it left are one line, the notice's", async () => {
  const t = START - 20 * H
  const db = world([failed("f1", t)], { links: [link("L2", { sent_via: "failed", sent_at: at(t), expires_at: LIVE_UNTIL })] })
  const board = await loadNoticeBoard(db as never, t + 60_000)
  assert.deepEqual([board.failed.map((g) => g.staffId), board.sheetless], [[GARY], []])
  // Blu's sheet text bounced on the same party: his own line.
  const both = world([failed("f1", t)], { links: [link("L2", { sent_via: "failed", sent_at: at(t), expires_at: LIVE_UNTIL }), link("L9", { staff_member_id: BLU, sent_via: "failed", sent_at: at(t), expires_at: LIVE_UNTIL })] })
  assert.deepEqual((await loadNoticeBoard(both as never, t + 60_000)).sheetless.map((g) => g.staffId), [BLU])
})

test("ring · a chef a sheet never reached, three hours before the party: called once, in its own words", async () => {
  const t = START - 10 * H
  const db = world([], { links: [link("L2", { sent_via: "failed", sent_at: at(t), expires_at: LIVE_UNTIL })] })
  assert.equal(sheetlessAlarmText("Gary", ORDER), "师傅未确认：Gary 没收到 11月14日下午5:30 Irvine（Joyce）那场的备料单，手里没有能打开的，派对不到 3 小时就开始。")
  const { calls, call } = caller()
  assert.deepEqual(await ringUnackedNotices(db as never, START - 3 * H - 60_000, { call }), [])
  const now = START - 2.5 * H
  const out = await ringUnackedNotices(db as never, now, { call })
  assert.deepEqual(calls, [{ to: GARY_E164, text: sheetlessCallText(ORDER, now) }])
  assert.deepEqual(out.map((r) => [r.chef, r.failedSend, r.called, r.notices, r.why]), [["Gary", true, true, ["sheet:link:L2"], sheetlessAlarmText("Gary", ORDER)]])
  assert.deepEqual(db.tables.lead_watch_notified.map((m) => m.key), ["cn:ring:sheet:link:L2"])
  const again = caller()
  assert.deepEqual(await ringUnackedNotices(db as never, START - 2.3 * H, { call: again.call }), [])
  assert.equal(again.calls.length, 0)
})
