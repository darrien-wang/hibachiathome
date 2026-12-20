import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { cityPages } from "../config/city-pages"
import { faqAllEntries } from "../config/faq-groups"
import { calcSimpleEstimate, isWeekdayEligibleDate, PARTY_SIZE_CUSTOM_FROM } from "../config/pricing-rules"
import { cityGuides, getAiFacts, getFaqForAi, renderLlmsTxt, SITE } from "../lib/ai-facts"
import { GET as openApi } from "../app/openapi.json/route"
import { GET as shortText } from "../app/llms.txt/route"
import { GET as fullText } from "../app/llms-full.txt/route"

const date = new Date("2026-12-20T17:00:00Z")
const full = renderLlmsTxt(true, date)
const short = renderLlmsTxt(false, date)

test("local guide directory matches published city paths and county coverage", () => {
  const paths = cityPages.map(p => SITE + "/hibachi-at-home/" + p.slug)
  assert.equal(new Set(paths).size, cityPages.length)
  assert.deepEqual(cityGuides.map(g => g.href).sort(), paths.sort())
  for (const {city, county, href} of cityGuides) {
    assert.ok(short.includes(county))
    assert.equal(full.split("[" + city + "](" + href + ")").length, 2)
    assert.ok(!short.includes(href))
  }
  assert.ok(short.includes("Santa Barbara County"))
  assert.ok(full.includes("[Santa Barbara](" + SITE + "/hibachi-at-home/santa-barbara)"))
})

test("holiday exception and free appetizer for large groups stay separate", () => {
  for (const [when, value] of [["2026-12-24", 898.50], ["2026-12-31", 898.50], ["2027-01-04", 823.50]] as const) {
    const quote = calcSimpleEstimate({adults: 15, kids: 0, weekdaySpecial: isWeekdayEligibleDate(when)})
    assert.equal(quote.total, value)
  }
  assert.match(short, /2026-12-20 to 2027-01-03/)
  assert.match(short, /20\+ adults on any day/)
  const answer = getFaqForAi().find(f => f.answer.includes("$54.90"))?.answer
  assert.match(answer ?? "", /excluding holiday periods/i)
  for (const path of ["private-hibachi-chef", "mobile-hibachi", "hibachi-catering", "on-site-grill-catering"]) {
    assert.match(readFileSync("app/" + path + "/page.tsx","utf8"), /Weekday Special[^\n]*Holiday periods are excluded/)
  }
})

test("public agent instructions explain provisional capacity, unavailable mileage and custom pricing", async () => {
  const spec = await openApi().json()
  const check = spec.paths["/api/quote/slot-availability"].get
  const price = spec.paths["/api/agent/price"].get
  assert.match(check.summary, /estimated availability/i)
  assert.match(check.responses["200"].description, /unlisted times/)
  assert.match(JSON.stringify(price), /travel.drivingMiles is null/)
  assert.ok(JSON.stringify(price).includes(PARTY_SIZE_CUSTOM_FROM + "+"))
  const post = spec.paths["/api/agent/quote-request"].post
  assert.ok(post.requestBody.content["application/json"].schema.required.includes("customerConsent"))
  for (const output of [JSON.stringify(getAiFacts(date)), short, full, await shortText().text(), await fullText().text()]) {
    assert.match(output, /customQuote/)
    assert.match(output, /travel.drivingMiles is null/)
    assert.match(output, /does not reserve a date/)
    assert.doesNotMatch(output, /returns open start times|any party exactly|for the exact fee/i)
  }
})

test("the human FAQ, structured answers and AI text share booking and rental guidance", () => {
  const answers = getFaqForAi()
  assert.equal(answers.length, faqAllEntries.length)
  for (const {question, answer} of faqAllEntries) {
    assert.equal(answers.find(i => i.question === question)?.answer, answer.trim())
    assert.ok(full.includes(answer.trim()))
  }
  const rsvp = faqAllEntries.find(i => i.question.includes("RSVP"))
  assert.equal(rsvp?.cta?.href, "/quote?source=faq")
  assert.match(rsvp?.answer ?? "", /10 guests are confirmed and four are undecided/)
  assert.match(full, /Requesting a quote does not reserve your date/)
  assert.match(full, /date and start time, enter the city or ZIP/)
  const reservation = faqAllEntries.find(i => i.question === "How do I make a reservation?")
  assert.match(reservation?.answer ?? "", /Lock your date/)
  assert.doesNotMatch(reservation?.answer ?? "", /deposit/i)
  assert.match(full, /overnight guests and dinner visitors/)
  assert.match(full, /whether the chef counts/)
})
