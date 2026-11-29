// Owner 2026-11-29: sign-in codes from short codes (22395, 78156) rang the phone as
// customers nobody had answered. A short code is a service, never a customer.
//   npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { isShortCode } from "../lib/inbox"

test("short codes are services, real numbers are not", () => {
  for (const sc of ["+122395", "+178156", "22395", "+1262966"]) assert.equal(isShortCode(sc), true, sc)
  for (const n of ["+12137707788", "+14097526784", "+447911123456", "+5215512345678", null]) assert.equal(isShortCode(n), false, String(n))
})
