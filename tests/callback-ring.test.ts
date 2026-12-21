// Layer-2 self-test: which texts ring the owner's App as 请回电 (lib/callback-ring.ts, 2026-10-09).
// The two texts Jose sent on 10-09 while driving must ring; a customer who says they will call
// us, or asks us not to call, must not.
//   npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { LIVE_PARTY_RING_HOURS_PT, MAX_RINGS, isLivePartyAlarm, openFromRows, ringsAllowed, spokenName, wantsCall, withinRingHours } from "../lib/callback-ring"

test("callback · Jose's two texts on 10-09 ring", () => {
  assert.equal(wantsCall("If you can call me that'd be great. I'm driving."), true)
  assert.equal(wantsCall("Call now if you can please"), true)
})

test("callback · other ways of asking for a call", () => {
  for (const t of [
    "Can you give me a call?",
    "could someone call me back",
    "Please call when you get a chance",
    "Is it possible to talk on the phone?",
    "I'd prefer a phone call",
    "Llámame por favor",
    "me puedes llamar?",
  ]) assert.equal(wantsCall(t), true, t)
})

test("callback · not a request for us to call", () => {
  for (const t of [
    "I'll call you tomorrow",
    "Please don't call, I'm at work - text only",
    "I can't talk right now",
    "What time does the chef arrive?",
    "Can I call you?",
    "no me llames, mándame mensaje",
    "",
    // 11-24 Menifee: he meant to call us, and it rang the owner twice
    "Can I call this number?",
    "I'll call back later",
    "I’ll call back in 10 min", // iPhone apostrophe
    "We will call this number next week",
  ]) assert.equal(wantsCall(t), false, t)
})

test("callback · asking us to call still rings when they also offer to call", () => {
  assert.equal(wantsCall("Can I call you, or can you call me?"), true)
  assert.equal(wantsCall("Please call this number when you can"), true)
  assert.equal(wantsCall("Call this number when you get a chance"), true)
})

// 12-18: a booked customer's arrival note the night before the party rang the owner. It tells the
// chef how to reach the host on the day; nobody needs to call now.
test("callback · an arrival note for the chef does not ring", () => {
  for (const t of [
    "You can call me when you arrive",
    "call me when u get here",
    "Please call me when you're outside, the gate is locked",
    "Can you call me when you arrive?",
    "Have the chef call me when they get here",
    "Just give me a call once you’re here",
    "When you arrive, call me",
    "When you get here please give us a ring",
    "Call us on arrival",
    "Call me when you're on your way",
    "Llámame cuando llegues",
    "Me puedes llamar cuando estés afuera",
    "Cuando lleguen me llaman",
  ]) assert.equal(wantsCall(t), false, t)
})

test("callback · a real ask still rings, with or without an arrival note", () => {
  for (const t of [
    "Call me when you get a chance",
    "Please call me when you can",
    "Can you call me when you have a minute?",
    "Call me when you're free",
    "Call me when you get this",
    "Call me when you get here. Also, can you call me now about the menu?",
    "Llámame cuando puedas",
  ]) assert.equal(wantsCall(t), true, t)
})

// 12-21: a customer said they were busy on a call of their own, and it rang 客人想跟你通电话; the
// owner pressed 1 and was put through mid-meeting (owner: 「以后app能不能不要一惊一乍的」).
test("callback · talking about a call without asking for one does not ring", () => {
  for (const t of [
    "In a conference call right now, will text after",
    "On a zoom call now, give me 20 min",
    "On a call now will text you right after",
    "I'm in a work call now",
    "I'm on call now, will text later",
    "Did you just call me?",
    "Did someone call me from this number?",
    "I missed a call back from you guys",
    "Thanks for the call back!",
    "Thank you for the quick call",
    "Will call back later",
    "Ok will call back in a bit",
    "Sorry was on a call, will text in 5",
    "Hey, in a meeting call now, will reply after",
    "Please don’t call me.", // iPhone apostrophe
    "No need to call me.",
    "Please don't give me a call.",
    "I do not want a call back.",
    "Did you just try to call me?",
    "Was that you trying to call me?",
    "Did y'all call me?",
    "Thank you for giving me a call back.",
  ]) assert.equal(wantsCall(t), false, t)
})

test("callback · a real ask still rings next to talk about a call", () => {
  for (const t of [
    "On a call now, can you call me in 10?",
    "I'm in a team call. Call me after 3",
    "I'm on my phone call me back",
    "Did you just call me? Please call me back",
    "Thanks for the call, can you call me again tomorrow?",
    "Can we hop on a quick call?",
    "Will you call me back?",
    "Can I get a call back?",
    "Call now if you can, I'm in the car",
    // An invitation to a call is not the customer being on one (review of the first cut, 12-21)
    "Could we talk on a quick call?",
    "Can you join me on a quick call now?",
    "Would love to get you on a quick call",
    "Can you guys hop on a call with me now?",
    // A question or thanks about a call, then a real ask
    "Was that you calling? Call me back please",
    "Thanks for giving me a call back, can you call me again Monday?",
    "I don't want to miss your call, please call me at 3",
  ]) assert.equal(wantsCall(t), true, t)
})

test("callback · one ring per request; each press of 2 buys one more (owner 11-24: 一次就够了)", () => {
  assert.equal(MAX_RINGS, 1)
  const req = { touchpoint_type: "callback_request", occurred_at: "2026-11-24T22:21:05.514Z", raw_payload_json: { phone: "+19512831883", why: "Can I call this number?" } }
  const ring1 = { touchpoint_type: "callback_ring", occurred_at: "2026-11-24T22:21:05.514Z", raw_payload_json: { attempt: 1 } }
  const rung = openFromRows("lead", [req, ring1])
  assert.equal(rung?.rings, 1)
  assert.equal(rung && rung.rings >= ringsAllowed(rung), true, "missed once: the sweep leaves it")
  const snoozed = openFromRows("lead", [req, ring1, { touchpoint_type: "callback_snooze", occurred_at: "2026-11-24T22:21:30.000Z", raw_payload_json: { until: "2026-11-24T22:31:30.000Z" } }])
  assert.equal(snoozed && ringsAllowed(snoozed), 2)
  assert.equal(snoozed && snoozed.rings < ringsAllowed(snoozed), true, "pressed 2: one more ring")
})

test("callback · the ring says a name, or the last four digits", () => {
  assert.equal(spokenName({ name: "Jose", phone: "+17605379943" }), "Jose")
  assert.equal(spokenName({ name: "Unknown Contact", phone: "+17605379943" }), "尾号 9 9 4 3 的客人")
  assert.equal(spokenName({ name: "+17605379943", phone: "+17605379943" }), "尾号 9 9 4 3 的客人")
})

test("callback · rings 8 AM to 10 PM Pacific only", () => {
  assert.equal(withinRingHours(Date.parse("2026-10-09T23:36:00Z")), true) // 16:36 PDT
  assert.equal(withinRingHours(Date.parse("2026-10-10T05:30:00Z")), false) // 22:30 PDT
  assert.equal(withinRingHours(Date.parse("2026-10-10T14:59:00Z")), false) // 07:59 PDT
  assert.equal(withinRingHours(Date.parse("2026-10-10T15:00:00Z")), true) // 08:00 PDT
})

test("callback · a ring written in the same instant as its request still counts", () => {
  // 11-02: the database handed back the ring before the request, the ring was dropped and the
  // owner was rung again 27 seconds later.
  const at = "2026-11-03T07:44:33.000Z"
  const open = openFromRows("lead", [
    { touchpoint_type: "callback_ring", occurred_at: at, raw_payload_json: { attempt: 1 } },
    { touchpoint_type: "callback_request", occurred_at: at, raw_payload_json: { phone: "+13105550143", name: "Jenna", why: "现场：测试" } },
  ])
  assert.equal(open?.rings, 1)
  assert.equal(open?.lastRingAt, Date.parse(at))
  const done = openFromRows("lead", [
    { touchpoint_type: "callback_done", occurred_at: "2026-11-03T07:50:00.000Z", raw_payload_json: { how: "heard" } },
    { touchpoint_type: "callback_request", occurred_at: at, raw_payload_json: { phone: "+13105550143" } },
  ])
  assert.equal(done, null)
})

test("callback · a live party alarm (why 现场…) rings until midnight", () => {
  assert.equal(isLivePartyAlarm("现场投诉：上菜慢，小孩没吃上"), true)
  assert.equal(isLivePartyAlarm("I'm driving"), false)
  assert.equal(isLivePartyAlarm(""), false)
  assert.equal(withinRingHours(Date.parse("2026-11-03T06:40:00Z"), LIVE_PARTY_RING_HOURS_PT), true) // 22:40 PST
  assert.equal(withinRingHours(Date.parse("2026-11-03T06:40:00Z")), false) // a plain request stays quiet then
  assert.equal(withinRingHours(Date.parse("2026-11-03T14:30:00Z"), LIVE_PARTY_RING_HOURS_PT), false) // 06:30 PST
})
