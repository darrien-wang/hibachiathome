// Public pages never say how many chefs come (owner 2026-12-05): the chef count
// is planned around each party's final menu, so the site no longer states
// "one chef serves up to 30 guests", "a second chef past 30" or "two chefs, two
// grills". This test used to keep that number in step with GUESTS_PER_CHEF;
// now it keeps the number off the pages. The internal staffing rule
// (lib/dispatch-plan.ts) is untouched.
//   npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const FILES = [
  "config/city-pages.ts",
  "config/occasion-pages.ts",
  "config/occasion-city-pages.ts",
  "app/hibachi-catering/[city]/page.tsx",
  "app/hibachi-catering/page.tsx",
  "app/private-hibachi-chef/page.tsx",
  "app/on-site-grill-catering/page.tsx",
  "app/hibachi-at-home/page.tsx",
  "app/page.tsx",
  "lib/ai-facts.ts",
]

const PATTERNS = [
  /one chef\b[^.;"]{0,40}?\bup to/gi,
  /\bsecond chef/gi,
  /\b(?:two|three|four|2|3|4) chefs\b/gi,
  /\b(?:additional|more|multiple|extra) chefs\b/gi,
  /\bmulti-chef\b/gi,
  /\bchefs? (?:and|&) (?:one |a )?(?:teppanyaki )?(?:grill|griddle)s? per\b/gi,
  /\b(?:chefs?|grills?|griddles?|crews?)\b[^.;"]{0,40}?\bper \d+ guests\b/gi,
  /\b(?:one|1) per \d+\b/gi,
  /\b(?:two|second) grills?\b/gi,
  /\bGUESTS_PER_CHEF\b/g,
]

test("wording · public pages don't say how many chefs come", () => {
  const hits: string[] = []
  for (const file of FILES) {
    const text = readFileSync(file, "utf8")
    for (const re of PATTERNS) {
      for (const m of text.matchAll(re)) hits.push(`${file}: "${m[0]}"`)
    }
  }
  assert.deepEqual(hits, [])
})
