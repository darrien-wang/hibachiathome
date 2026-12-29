import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

import { INVITE_STEPS, privatePlannerMessage } from "../lib/planner-host-copy"
import { ORDER_SOP_STEPS } from "../lib/order-sop"

const example = "https://example.invalid/host"

test("the private link stands alone and the guest instructions name both controls", () => {
  const message = privatePlannerMessage(example)
  assert.deepEqual(message.split("\n"), ["Private planner link for you only", example, INVITE_STEPS])
  assert.match(INVITE_STEPS, /"Share".*"Share invite link"/)
  assert.equal(message.split(example).length, 2)
  assert.ok(message.length - example.length <= 94)
})

test("booking templates distinguish the private link and the planner homepage", () => {
  const step = ORDER_SOP_STEPS.find((s) => s.id === "w_planner")!
  assert.ok(step.build({ plannerLink: example }).includes(privatePlannerMessage(example)))
  const fallback = step.build({})
  assert.ok(fallback.includes(INVITE_STEPS))
  assert.doesNotMatch(fallback, /private|same link|undefined/i)
})

test("unlock text, email and both desk shortcuts use the host guidance", () => {
  const source = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8")
  const unlock = source("app/api/planner-unlock/route.ts")
  assert.ok(unlock.includes("privatePlannerMessage(plannerUrl)"))
  assert.match(unlock, /keep it private\.",\s*plannerUrl,\s*INVITE_STEPS,/)
  assert.ok(unlock.includes("Reply STOP to opt out."))
  for (const dialog of ["LeadDialog", "OrderDialog"]) {
    const text = source("components/admin/workbench/" + dialog + ".tsx")
    assert.match(text, /privatePlannerMessage\((link|await plannerLink\(\))\)/)
    assert.doesNotMatch(text, /share it with your guests/i)
  }
  assert.doesNotMatch(unlock, /send (it|this) to your guests/i)
})
