import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { getAiFacts, getFaqForAi, renderLlmsTxt } from "../lib/ai-facts"
import { faqItemsEs } from "../config/faq-es"

// Named requests can be made individually. A blanket staff or name guarantee
// must not appear in public copy, structured answers, or the confirmation draft.
const staffing = /own (?:socal |southern california )?(?:employees|chefs|crew|team)|gig[- ](?:app|workers|marketplace)|nuestro propio equipo/i
const identity = /confirmed by name|confirm your chef by name|named before your party|know exactly which chef|confirmamos el nombre de tu chef|confirmado por nombre|let you know who.s cooking before/i
function checkCopy(label: string, copy: string) {
  assert.doesNotMatch(copy, staffing, label)
  assert.doesNotMatch(copy, identity, label)
}

test("chef copy in AI summaries and FAQ answers", () => {
  checkCopy("for-ai", JSON.stringify([getAiFacts(), getFaqForAi()]))
  checkCopy("llms.txt", renderLlmsTxt(false))
  const full = renderLlmsTxt(true)
  checkCopy("llms-full.txt", full)
  checkCopy("Spanish FAQ", JSON.stringify(faqItemsEs))
  assert.match(full, /priority to rebook/i)
  assert.ok(faqItemsEs.some(({ answer }) => /prioridad/i.test(answer)))
})

test("chef copy on landing, quote and confirmation surfaces", () => {
  for (const file of [
    "app/page.tsx", "app/private-hibachi-chef/page.tsx",
    "app/hibachi-catering/page.tsx", "app/on-site-grill-catering/page.tsx",
    "app/quote/QuoteBuilderClient.tsx", "app/deposit/success/DepositSuccessClient.tsx",
    "components/city/landing-hero.tsx", "components/city/city-landing-hero.tsx",
    "components/city/landing-parts.tsx", "components/es/party-planner-section-es.tsx",
    "components/admin/workbench/OrderDialog.tsx",
  ]) {
    checkCopy(file, readFileSync(file, "utf8"))
  }
})
