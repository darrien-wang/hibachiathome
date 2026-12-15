// Is the customer talking with us right now? Automated texts ask before they go
// out (lib/live-conversation.ts, owner 2026-12-14).
//   npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { callConnected, liveConversationFrom, liveReasonZh, withTimeout, LIVE_CONVERSATION_MS, type ConvCall } from "../lib/live-conversation"

const now = Date.parse("2026-12-10T19:09:00Z") // 11:09 PT, the minute Andrew got "everyone has picked"
const ago = (min: number) => new Date(now - min * 60_000).toISOString()
type Line = { sid: string; direction: "inbound" | "outbound"; body: string; at: string }
const text = (sid: string, direction: "inbound" | "outbound", agoMin: number, body: string): Line => ({ sid, direction, at: ago(agoMin), body })
const call = (p: Partial<ConvCall> & { agoMin: number }): ConvCall => ({
  sid: p.sid ?? "CA1",
  direction: p.direction ?? "inbound",
  status: p.status ?? "completed",
  duration: p.duration ?? 120,
  at: ago(p.agoMin),
})
const none = new Set<string>()

test("live · the desk texted the final total 6 minutes ago: live (Andrew, 2026-12-10)", () => {
  const thread = [
    text("IN1", "inbound", 71, "We talked about getting someone to cook for our holiday party"),
    text("OUT1", "outbound", 6, "Everyone's picks are in, Andrew, and the final total for Monday comes to $1,529.80 cash."),
  ]
  const r = liveConversationFrom(thread, [], none, now)
  assert.equal(r.live, true)
  assert.equal(r.reason, "our_reply")
  assert.equal(r.at, ago(6))
})

test("live · the customer texted 2 hours ago: live", () => {
  const r = liveConversationFrom([text("IN1", "inbound", 120, "Can I make one edit")], [], none, now)
  assert.equal(r.live, true)
  assert.equal(r.reason, "customer_text")
})

test("live · nothing for 4 hours: not live", () => {
  const thread = [text("IN1", "inbound", 240, "Thanks will do"), text("OUT1", "outbound", 239, "Thanks for telling us, Andrew.")]
  assert.deepEqual(liveConversationFrom(thread, [], none, now), { live: false, reason: null, at: null })
})

test("live · our own signed texts do not make a conversation", () => {
  const thread = [text("OUT1", "outbound", 10, "Real Hibachi: Andrew just joined your hibachi party - 1 of 21 in.")]
  assert.equal(liveConversationFrom(thread, [], none, now).live, false)
})

test("live · the machine's unsigned texts filed as automatic do not either (template B, the 72-hour text)", () => {
  const thread = [text("OUT1", "outbound", 10, "Hi Andrew, it's Rowling from Real Hibachi. Your party is Monday the 14th at 5:30 PM.")]
  assert.equal(liveConversationFrom(thread, [], new Set(["OUT1"]), now).live, false)
  // the same text with no record of who sent it counts as a person's
  assert.equal(liveConversationFrom(thread, [], none, now).live, true)
})

test("live · a call from them in the last 3 hours, answered or not, is live; the newest event is reported", () => {
  const r = liveConversationFrom([text("IN1", "inbound", 90, "ok")], [call({ agoMin: 20, status: "no-answer", duration: 0 })], none, now)
  assert.equal(r.live, true)
  assert.equal(r.reason, "call")
  assert.equal(r.at, ago(20))
})

test("live · a call still ringing is live whenever it started", () => {
  const r = liveConversationFrom([], [call({ agoMin: 0, status: "in-progress" })], none, now)
  assert.equal(r.live, true)
})

test("live · our call nobody picked up is not a conversation; one that went a minute is (review 2026-12-15)", () => {
  // the owner ringing a customer who does not answer must not hold the 24-hour text
  assert.equal(liveConversationFrom([], [call({ agoMin: 20, direction: "outbound-api", status: "no-answer", duration: 0 })], none, now).live, false)
  assert.equal(liveConversationFrom([], [call({ agoMin: 20, direction: "outbound-api", duration: 30 })], none, now).live, false)
  assert.equal(liveConversationFrom([], [call({ agoMin: 20, direction: "outbound-api", duration: 90 })], none, now).live, true)
})

test("live · a tapback or a bare thanks from the customer holds nothing; a real message does", () => {
  const liked = text("IN1", "inbound", 15, "Liked \u201cReal Hibachi: Andrew just joined your hibachi party - 1 of 21 in.\u201d")
  assert.equal(liveConversationFrom([liked], [], none, now).live, false)
  assert.equal(liveConversationFrom([text("IN1", "inbound", 15, "Thank you!")], [], none, now).live, false)
  assert.equal(liveConversationFrom([text("IN1", "inbound", 15, "Can we add 2 more people?")], [], none, now).live, true)
})

test("live · an old call is not", () => {
  assert.equal(liveConversationFrom([], [call({ agoMin: 200 })], none, now).live, false)
})

test("live · the window is 3 hours", () => {
  assert.equal(LIVE_CONVERSATION_MS, 3 * 3600_000)
  assert.equal(liveConversationFrom([text("IN1", "inbound", 179, "x")], [], none, now).live, true)
  assert.equal(liveConversationFrom([text("IN1", "inbound", 181, "x")], [], none, now).live, false)
})

test("connected · a call in that somebody picked up counts; one nobody picked up does not", () => {
  const picked = call({ agoMin: 60, duration: 240 })
  assert.equal(callConnected(picked, [{ ...picked, sid: "LEG1", direction: "outbound-dial", duration: 200 }]), true)
  assert.equal(callConnected(call({ agoMin: 60, duration: 8 }), null), false)
  assert.equal(callConnected(call({ agoMin: 60, duration: 30 }), [{ ...picked, sid: "LEG1", direction: "outbound-dial", status: "no-answer", duration: 0 }]), false)
  assert.equal(callConnected(call({ agoMin: 60, status: "busy", duration: 0 }), null), false)
})

test("connected · a call in counts only when its legs could be read and someone talked 30 s or more (review 2026-12-15)", () => {
  // unreadable legs are "not proven": a yes here stops the 72-hour text for good
  assert.equal(callConnected(call({ agoMin: 60, duration: 240 }), null), false)
  const short = call({ agoMin: 60, duration: 240 })
  assert.equal(callConnected(short, [{ ...short, sid: "LEG1", direction: "outbound-dial", duration: 12 }]), false)
})

test("connected · a call out counts from a minute up (shorter is a voicemail greeting)", () => {
  assert.equal(callConnected(call({ agoMin: 60, direction: "outbound-api", duration: 75 }), null), true)
  assert.equal(callConnected(call({ agoMin: 60, direction: "outbound-api", duration: 25 }), null), false)
})

test("reason · the desk line says who spoke and when", () => {
  assert.equal(liveReasonZh({ live: true, reason: "our_reply", at: ago(6) }, now), "我们 6 分钟前人工回过客人")
  assert.equal(liveReasonZh({ live: true, reason: "customer_text", at: ago(0) }, now), "客人刚刚发过短信")
  assert.equal(liveReasonZh({ live: true, reason: "call", at: ago(12) }, now), "12 分钟前和客人通过电话")
})

test("timeout · a slow or failing read gives the old behaviour", async () => {
  assert.equal(await withTimeout(new Promise<string>(() => {}), 20, "fallback", "test"), "fallback")
  assert.equal(await withTimeout(Promise.reject(new Error("twilio down")), 1000, "fallback", "test"), "fallback")
  assert.equal(await withTimeout(Promise.resolve("read"), 1000, "fallback", "test"), "read")
})
