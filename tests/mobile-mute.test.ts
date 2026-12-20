// 不再提醒 on the App's reminders (owner 2026-12-19, lib/mobile-mute.ts): a 客服没回 item gets the desk's own
// 「不用回」, so the desk's inbox and the phone agree it is handled, and the next message rings again.
// In-memory database and canned Twilio lists, like tests/inbox-order-flow.test.ts.
//   npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { computeInbox } from "../lib/inbox"
import { appNote, muteMobileEvent, raiseAckedUntil, raiseChefMark } from "../lib/mobile-mute"
import type { TwilioMessage } from "../lib/sms-thread"
import { fakeSupabase, type Row } from "./fixtures/fake-supabase"

const OURS = "+12137707788"
// Not 555 numbers: the inbox drops those as our own test traffic. Exchange 000 is never assigned either.
const CUSTOMER = "+19090000142"
const STRANGER = "+19090000177"
const CHEF_PHONE = "+16260000102"
const CHEF_ID = "00000000-0000-4000-8000-0000000000c1"
const LEAD_ID = "00000000-0000-4000-8000-0000000000d1"
const ORDER_ID = "00000000-0000-4000-8000-0000000000a1"
// Noon Pacific on Wed Nov 13 2030: daytime, so the safety net is ringing.
const NOW = Date.parse("2030-11-13T20:00:00Z")
const MIN = 60_000
const H = 60 * MIN
const iso = (ms: number) => new Date(ms).toISOString()

const out = (to: string, at: number, body: string): TwilioMessage => ({ sid: `SMo${at}`, direction: "outbound-api", body, from: OURS, to, status: "delivered", date_sent: iso(at), date_created: iso(at) })
const inb = (from: string, at: number, body: string): TwilioMessage => ({ sid: `SMi${at}${body.length}`, direction: "inbound", body, from, to: OURS, status: "received", date_sent: iso(at), date_created: iso(at), num_media: "0" })

const lead = (over: Row = {}): Row => ({
  id: LEAD_ID,
  created_at: iso(NOW - 3 * 24 * H),
  full_name: "Test Customer",
  phone: CUSTOMER,
  normalized_phone: CUSTOMER.slice(-10),
  status: "qualified",
  merged_into: null,
  acked_until: null,
  hold_until: null,
  hold_set_at: null,
  ...over,
})

type World = { tables?: Record<string, Row[]>; inbound?: TwilioMessage[]; outbound?: TwilioMessage[] }

/** One database for the whole test; Twilio answers from the world's lists, which a test may change between calls. */
function setup(w: World) {
  const db = fakeSupabase({
    staff_members: [{ id: CHEF_ID, display_name: "Chef A", full_name: null, phone: CHEF_PHONE.slice(-10), role: "chef" }],
    leads: [lead()],
    ...(w.tables ?? {}),
  })
  const run = async <T>(fn: () => Promise<T>): Promise<T> => {
    const saved = { fetch: globalThis.fetch, sid: process.env.TWILIO_ACCOUNT_SID, token: process.env.TWILIO_AUTH_TOKEN, caller: process.env.TWILIO_CALLER_ID }
    process.env.TWILIO_ACCOUNT_SID = "ACtest"
    process.env.TWILIO_AUTH_TOKEN = "test"
    process.env.TWILIO_CALLER_ID = OURS
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (!url.startsWith("https://api.twilio.com/")) throw new Error(`mute test: unexpected request ${url}`)
      const list = url.includes("Messages.json?From=") ? (w.outbound ?? []) : (w.inbound ?? [])
      return new Response(JSON.stringify({ messages: list }), { headers: { "content-type": "application/json" } })
    }) as typeof fetch
    try {
      return await fn()
    } finally {
      globalThis.fetch = saved.fetch
      for (const [k, v] of [["TWILIO_ACCOUNT_SID", saved.sid], ["TWILIO_AUTH_TOKEN", saved.token], ["TWILIO_CALLER_ID", saved.caller]] as const) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  }
  return {
    db,
    /** What the phone sees (Twilio read fresh, so one test cannot see another's cached lists). */
    events: (now = NOW) => run(async () => (await computeInbox(db as never, now, { noCache: true })).events),
    mute: (key: string, now = NOW) => run(() => muteMobileEvent(db as never, key, "owner", now)),
  }
}

test("不再提醒 · a customer's text: the lead gets the desk's 「不用回」, and only the next text rings again", async () => {
  const w: World = { inbound: [inb(CUSTOMER, NOW - 45 * MIN, "Do you bring the propane?")] }
  const s = setup(w)
  const [sms] = await s.events()
  assert.equal(sms.kind, "sms")
  assert.equal(sms.leadId, LEAD_ID)

  // The mark is the reminder's own message, not the moment of the tap (Codex DESK-03, 2026-12-20).
  assert.equal(sms.at, iso(NOW - 45 * MIN))
  assert.deepEqual(await s.mute(sms.key), { ok: true, done: "lead", leadId: LEAD_ID, ackedUntil: sms.at })
  // The desk's watermark (acked_until, what `desk ack <leadId>` moves), and a note on the timeline.
  assert.deepEqual(s.db.writes.map((x) => [x.table, x.op]), [["leads", "update"], ["lead_touchpoints", "insert"]])
  assert.deepEqual(s.db.writes[0].values, { acked_until: sms.at, updated_at: iso(NOW) })
  assert.deepEqual(s.db.writes[0].rows.map((r) => r.id), [LEAD_ID])
  const note = s.db.writes[1].values as Row
  assert.equal(note.lead_id, LEAD_ID)
  assert.equal(note.touchpoint_type, "agent_note")
  const payload = note.raw_payload_json as Row
  // The note tells the tap apart from how far it marked.
  assert.equal(payload.note, appNote(sms.at, iso(NOW)))
  assert.match(String(payload.note), /处理到 .+ 那条为止（手机上 .+ 点的「不再提醒」/)
  assert.deepEqual([payload.actor, payload.via, payload.acked_until, payload.tapped_at, payload.event_kind], ["owner", "app", sms.at, iso(NOW), "sms"])

  assert.deepEqual(await s.events(NOW + MIN), [], "handled for the desk and the phone alike")
  w.inbound = [...(w.inbound ?? []), inb(CUSTOMER, NOW + 5 * MIN, "Also, can we add two guests?")]
  const again = await s.events(NOW + 40 * MIN)
  assert.equal(again.length, 1)
  assert.equal(again[0].kind, "sms")
  assert.notEqual(again[0].key, sms.key)
  assert.equal(again[0].body, "Also, can we add two guests?")
})

test("不再提醒 · a new lead nobody answered in 30 minutes: marked the same way, off the list", async () => {
  // created_at as the database writes it, microseconds and all: the mark keeps them, so it never rounds below the row.
  const created = "2030-11-13T19:20:00.123456+00:00"
  assert.equal(Date.parse(created), NOW - 40 * MIN + 123)
  const s = setup({ tables: { leads: [lead({ status: "new", created_at: created, lead_source: "landing_inline", guest_count: 12 })] } })
  const [fresh] = await s.events()
  assert.deepEqual([fresh.kind, fresh.key], ["lead", `lead:${LEAD_ID}`])
  assert.deepEqual(await s.mute(fresh.key), { ok: true, done: "lead", leadId: LEAD_ID, ackedUntil: created })
  assert.deepEqual(await s.events(NOW + MIN), [])
})

test("不再提醒 · the customer wrote again after the phone looked: nothing is marked, the newer text stays open", async () => {
  const w: World = { inbound: [inb(CUSTOMER, NOW - 45 * MIN, "Do you bring the propane?")] }
  const s = setup(w)
  const [seen] = await s.events(NOW - 10 * MIN)
  w.inbound = [...(w.inbound ?? []), inb(CUSTOMER, NOW - 6 * MIN, "And plates?")]
  assert.deepEqual(await s.mute(seen.key), { ok: true, done: "gone" })
  assert.deepEqual(s.db.writes, [])
  assert.equal((await s.events())[0].body, "And plates?")
})

test("不再提醒 · already answered: nothing to mark", async () => {
  const w: World = { inbound: [inb(CUSTOMER, NOW - 45 * MIN, "Do you bring the propane?")] }
  const s = setup(w)
  const [sms] = await s.events(NOW - 5 * MIN)
  w.outbound = [out(CUSTOMER, NOW - 2 * MIN, "We do, it comes with the grill.")]
  assert.deepEqual(await s.mute(sms.key), { ok: true, done: "gone" })
  assert.deepEqual(s.db.writes, [])
})

test("不再提醒 · a text whose lead is older than the inbox's 90-day lookup: the lead on that number is marked", async () => {
  const s = setup({ inbound: [inb(CUSTOMER, NOW - 45 * MIN, "Booking again for March")], tables: { leads: [lead({ created_at: iso(NOW - 200 * 24 * H) })] } })
  const [sms] = await s.events()
  assert.equal(sms.leadId, null)
  assert.deepEqual(await s.mute(sms.key), { ok: true, done: "lead", leadId: LEAD_ID, ackedUntil: sms.at })
  assert.deepEqual(await s.events(NOW + MIN), [])
})

test("不再提醒 · a chef's text: his 「不用回」 mark, as `desk ack <his number>` writes it", async () => {
  const s = setup({ inbound: [inb(CHEF_PHONE, NOW - 40 * MIN, "备料单打不开，再发一次")] })
  const [chef] = await s.events()
  assert.equal(chef.kind, "chef")
  assert.deepEqual(await s.mute(chef.key), { ok: true, done: "chef", ackedUntil: chef.at })
  assert.deepEqual(s.db.writes.map((x) => [x.table, x.op, x.values]), [
    ["lead_watch_notified", "insert", { key: `chef:ack:${CHEF_PHONE.slice(-10)}`, kind: "chef", notified_at: chef.at }],
  ])
  assert.deepEqual(await s.events(NOW + MIN), [])
})

test("不再提醒 · no 「不用回」 on the workbench (a number with no lead, a held order change, an owner ask): the phone mutes it alone", async () => {
  const stranger = setup({ inbound: [inb(STRANGER, NOW - 45 * MIN, "Is this the hibachi place?")] })
  const [sms] = await stranger.events()
  assert.equal(sms.leadId, null)
  assert.deepEqual(await stranger.mute(sms.key), { ok: true, done: "phone_only" })
  assert.deepEqual(stranger.db.writes, [])

  const order = { id: ORDER_ID, order_no: "RH-20301105-0001", customer_name: "Test Customer", customer_phone: "+16260000150", event_start: "2030-11-14T17:30:00+00:00", event_address: "1 Test St, Irvine, CA 92602", order_status: "active", deposit_status: "paid_verified", source_ref: "web-1", source_metadata: {}, created_at: "2030-11-05T00:00:00Z" }
  const held = { id: "r1", order_id: ORDER_ID, external_order_id: null, request_source: "order_page_within_48h", status: "received", customer_name: "Test Customer", customer_message: "Please add two guests", change_summary: [{ field: "guest_count", label: "Guest Count", before: "8", after: "10" }], created_at: iso(NOW - 40 * MIN) }
  const change = setup({ tables: { orders: [order], invoice_update_requests: [held] } })
  const [e] = await change.events()
  assert.equal(e.kind, "order_change")
  assert.deepEqual(await change.mute(e.key), { ok: true, done: "phone_only" })
  assert.deepEqual(change.db.writes, [], "a change is confirmed in the workbench, never by a mute")

  const ask = setup({})
  assert.deepEqual(await ask.mute("owner_ask:00000000-0000-4000-8000-0000000000e1"), { ok: true, done: "phone_only" })
  assert.deepEqual(ask.db.writes, [])
})

// ---- Codex DESK-03 (2026-12-20): the tap marks the reminder's own message, never "everything up to now" ----

const mail = (type: "email_inbound" | "email_outbound", at: number): Row => ({
  id: `tp-${type}-${at}`,
  lead_id: LEAD_ID,
  touchpoint_type: type,
  occurred_at: iso(at),
  created_at: iso(at),
  raw_payload_json: { subject: "Re: Your hibachi quote", snippet: "Re: Your hibachi quote" },
})

// One lead has a reminder per kind, each with its own key. A tap on an old one (a new inquiry, a call, an
// email, 49 minutes old) while a text came in 1, 6 or 33 minutes ago - the first still inside the 2-minute
// grace, so the phone has not even seen it - must leave that text ringing. Before the fix all nine vanished.
for (const kind of ["lead", "call", "email"] as const) {
  for (const gap of [1, 6, 33]) {
    test(`不再提醒 · an old ${kind} reminder tapped while a text came in ${gap} min ago: the text stays open`, async () => {
      const OLD = NOW - 49 * MIN
      const tables: Record<string, Row[]> =
        kind === "email"
          ? { leads: [lead()], lead_touchpoints: [mail("email_outbound", NOW - 70 * MIN), mail("email_inbound", OLD)] }
          : { leads: [lead({ status: "new", created_at: iso(OLD), lead_source: kind === "call" ? "phone_inbound" : "landing_inline", guest_count: 12 })] }
      const s = setup({ tables, inbound: [inb(CUSTOMER, NOW - gap * MIN, "Also, can we do 6 pm instead?")] })
      const old = (await s.events()).find((e) => e.kind === kind)
      assert.ok(old, `the ${kind} reminder is up`)
      assert.deepEqual(await s.mute(old.key), { ok: true, done: "lead", leadId: LEAD_ID, ackedUntil: old.at })
      const later = await s.events(NOW + 5 * MIN)
      assert.ok(!later.some((e) => e.key === old.key), "the tapped reminder is handled")
      assert.equal(later.find((e) => e.kind === "sms")?.body, "Also, can we do 6 pm instead?", `${kind} + ${gap} min: the newer text still rings`)
    })
  }
}

test("不再提醒 · an old text tapped after an email came in: the email stays open", async () => {
  const s = setup({ inbound: [inb(CUSTOMER, NOW - 49 * MIN, "Do you bring the propane?")], tables: { lead_touchpoints: [mail("email_outbound", NOW - 70 * MIN), mail("email_inbound", NOW - 3 * MIN)] } })
  const sms = (await s.events()).find((e) => e.kind === "sms")
  assert.ok(sms)
  assert.deepEqual(await s.mute(sms.key), { ok: true, done: "lead", leadId: LEAD_ID, ackedUntil: sms.at })
  const later = await s.events(NOW + 5 * MIN)
  assert.ok(!later.some((e) => e.kind === "sms"), "the tapped text is handled")
  assert.ok(later.some((e) => e.kind === "email"), "the newer email still rings")
})

test("不再提醒 · taps out of order: a late tap on an older reminder never pulls a newer mark back", async () => {
  const s = setup({ inbound: [inb(CUSTOMER, NOW - 20 * MIN, "Can we add two guests?")], tables: { leads: [lead({ status: "new", created_at: iso(NOW - 49 * MIN), lead_source: "phone_inbound" })] } })
  const before = await s.events()
  const call = before.find((e) => e.kind === "call")
  const sms = before.find((e) => e.kind === "sms")
  assert.ok(call && sms)
  assert.deepEqual(await s.mute(sms.key), { ok: true, done: "lead", leadId: LEAD_ID, ackedUntil: sms.at })
  assert.deepEqual(await s.mute(call.key, NOW + MIN), { ok: true, done: "gone" })
  assert.equal(s.db.tables.leads[0].acked_until, sms.at)
  assert.equal(s.db.writes.filter((x) => x.table === "leads").length, 1)
})

test("不再提醒 · the mark only moves forward, also when two taps land together", async () => {
  const plain = fakeSupabase({ leads: [lead({ acked_until: iso(NOW - 10 * MIN) })] })
  assert.equal(await raiseAckedUntil(plain as never, LEAD_ID, iso(NOW - 30 * MIN), NOW), false)
  assert.deepEqual(plain.writes, [])
  assert.equal(await raiseAckedUntil(plain as never, LEAD_ID, iso(NOW - 5 * MIN), NOW), true)
  assert.equal(plain.tables.leads[0].acked_until, iso(NOW - 5 * MIN))

  // Another tap's newer mark lands between our read and our write: the compare-and-set misses, we read
  // again, see it reached further than ours, and leave it.
  const db = fakeSupabase({ leads: [lead({ acked_until: iso(NOW - 60 * MIN) })] })
  const from = db.from.bind(db)
  let raced = false
  ;(db as { from: (table: string) => unknown }).from = (table: string) => {
    const q = from(table) as Record<string, unknown> & { update: (v: unknown) => unknown }
    if (table !== "leads" || raced) return q
    const update = q.update
    q.update = (v: unknown) => {
      raced = true
      db.tables.leads[0].acked_until = iso(NOW - 10 * MIN)
      return update(v)
    }
    return q
  }
  assert.equal(await raiseAckedUntil(db as never, LEAD_ID, iso(NOW - 30 * MIN), NOW), false)
  assert.equal(db.tables.leads[0].acked_until, iso(NOW - 10 * MIN))
  assert.deepEqual(db.writes.map((x) => [x.table, x.op, x.rows.length]), [["leads", "update", 0]])
})


test("不再提醒 · a chef's mark only moves forward too, also when another write lands between read and write", async () => {
  const KEY = `chef:ack:${CHEF_PHONE.slice(-10)}`
  const DIGITS = CHEF_PHONE.slice(-10)
  const mark = (at: number): Row => ({ key: KEY, kind: "chef", notified_at: iso(at) })

  // In order: a newer mark stays, an older one moves up.
  const plain = fakeSupabase({ lead_watch_notified: [mark(NOW - 6 * MIN)] })
  assert.equal(await raiseChefMark(plain as never, DIGITS, iso(NOW - 40 * MIN)), false)
  assert.deepEqual(plain.writes, [])
  const older = fakeSupabase({ lead_watch_notified: [mark(NOW - 55 * MIN)] })
  assert.equal(await raiseChefMark(older as never, DIGITS, iso(NOW - 40 * MIN)), true)
  assert.equal(older.tables.lead_watch_notified[0].notified_at, iso(NOW - 40 * MIN))

  // A row at 55 minutes; between our read and our update another tap marks 6 minutes: the update misses
  // on the old value, we read again and leave the newer mark.
  const db = fakeSupabase({ lead_watch_notified: [mark(NOW - 55 * MIN)] })
  const from = db.from.bind(db)
  let raced = false
  ;(db as { from: (table: string) => unknown }).from = (table: string) => {
    const q = from(table) as Record<string, unknown> & { update: (v: unknown) => unknown }
    if (table !== "lead_watch_notified" || raced) return q
    const update = q.update
    q.update = (v: unknown) => {
      raced = true
      db.tables.lead_watch_notified[0].notified_at = iso(NOW - 6 * MIN)
      return update(v)
    }
    return q
  }
  assert.equal(await raiseChefMark(db as never, DIGITS, iso(NOW - 40 * MIN)), false)
  assert.equal(db.tables.lead_watch_notified[0].notified_at, iso(NOW - 6 * MIN))
  assert.deepEqual(db.writes.map((x) => [x.op, x.rows.length]), [["update", 0]])

  // No row yet; another tap inserts 6 minutes first: our insert clashes on the key (23505), we read again
  // and leave it. (The fake has no unique keys, so the clash is played here.)
  const empty = fakeSupabase({ lead_watch_notified: [] })
  const from2 = empty.from.bind(empty)
  let clashed = false
  ;(empty as { from: (table: string) => unknown }).from = (table: string) => {
    const q = from2(table) as Record<string, unknown>
    if (table !== "lead_watch_notified" || clashed) return q
    q.insert = () => {
      clashed = true
      empty.tables.lead_watch_notified.push(mark(NOW - 6 * MIN))
      return { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } }).then(ok) }
    }
    return q
  }
  assert.equal(await raiseChefMark(empty as never, DIGITS, iso(NOW - 40 * MIN)), false)
  assert.deepEqual(empty.tables.lead_watch_notified.map((r) => r.notified_at), [iso(NOW - 6 * MIN)])
})
