// Layer-2 self-test: a link to a lead older than the newest 300 the
// workbench lists opens that lead instead of 找不到这条线索 (2026-11-08:
// a customer's complaint had 305 newer leads and the owner could not open the
// conversation from the app). The API side follows merges; the dialog side
// decides when to fetch by id and what to show meanwhile.
//   npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { followMerges } from "../lib/lead-merge-chain"
import { leadSlot, wantsLeadFetch, type FetchedLead } from "../components/admin/workbench/lead-slot"
import type { LeadRow } from "../components/admin/workbench/helpers"

const row = (id: string) => ({ id }) as LeadRow
const chain = (links: Record<string, string>) => async (id: string) => links[id] ?? null

test("merges · a lead that was never merged opens itself", async () => {
  assert.equal(await followMerges("jenny", chain({})), "jenny")
})

test("merges · a folded-away lead opens the one it went into, across hops", async () => {
  assert.equal(await followMerges("a", chain({ a: "b" })), "b")
  assert.equal(await followMerges("a", chain({ a: "b", b: "c" })), "c")
})

test("merges · a loop stops instead of spinning, and the walk is capped", async () => {
  assert.equal(await followMerges("a", chain({ a: "b", b: "a" })), "b")
  const long = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`l${i}`, `l${i + 1}`]))
  assert.equal(await followMerges("l0", chain(long), 5), "l5")
})

test("slot · no ?lead= shows nothing and fetches nothing", () => {
  assert.deepEqual(leadSlot(null, null, null, true), { kind: "none" })
  assert.equal(wantsLeadFetch(null, null, null, true), false)
})

test("slot · a lead on the list opens from the list, no fetch", () => {
  const jenny = row("jenny")
  assert.deepEqual(leadSlot("jenny", jenny, null, true), { kind: "dialog", lead: jenny })
  assert.equal(wantsLeadFetch("jenny", jenny, null, true), false)
})

test("slot · while the list is still loading: nothing yet, no fetch (a listed lead must not flash 'not found')", () => {
  assert.deepEqual(leadSlot("jenny", null, null, false), { kind: "none" })
  assert.equal(wantsLeadFetch("jenny", null, null, false), false)
})

test("slot · a lead past the newest 300: fetch by id, show loading, then its dialog", () => {
  assert.equal(wantsLeadFetch("jenny", null, null, true), true)
  assert.deepEqual(leadSlot("jenny", null, null, true), { kind: "loading" })
  const fetched: FetchedLead = { asked: "jenny", lead: row("jenny") }
  assert.deepEqual(leadSlot("jenny", null, fetched, true), { kind: "dialog", lead: row("jenny") })
  assert.equal(wantsLeadFetch("jenny", null, fetched, true), false)
})

test("slot · not found only after the fetch also came back empty, and it is not asked again", () => {
  const empty: FetchedLead = { asked: "gone", lead: null }
  assert.deepEqual(leadSlot("gone", null, empty, true), { kind: "missing" })
  assert.equal(wantsLeadFetch("gone", null, empty, true), false)
})

test("slot · a failed fetch says so; clearing it (retry) fetches again", () => {
  const failed: FetchedLead = { asked: "jenny", lead: null, failed: true }
  assert.deepEqual(leadSlot("jenny", null, failed, true), { kind: "failed" })
  assert.equal(wantsLeadFetch("jenny", null, failed, true), false)
  assert.equal(wantsLeadFetch("jenny", null, null, true), true)
})

test("slot · a merged lead: loading while the URL follows, then the surviving lead, without a second fetch", () => {
  const merged: FetchedLead = { asked: "old", lead: row("survivor") }
  assert.deepEqual(leadSlot("old", null, merged, true), { kind: "loading" })
  assert.equal(wantsLeadFetch("old", null, merged, true), false)
  assert.deepEqual(leadSlot("survivor", null, merged, true), { kind: "dialog", lead: row("survivor") })
  assert.equal(wantsLeadFetch("survivor", null, merged, true), false)
})

test("slot · an answer for another lead does not count for this one", () => {
  const other: FetchedLead = { asked: "jenny", lead: row("jenny") }
  assert.equal(wantsLeadFetch("alyssa", null, other, true), true)
  assert.deepEqual(leadSlot("alyssa", null, other, true), { kind: "loading" })
})
