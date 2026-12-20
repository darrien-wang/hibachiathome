// What Real Hibachi tells AI assistants and agents (ChatGPT, Claude, Codex,
// Perplexity...) about itself - one source for /llms.txt, /llms-full.txt and
// the /for-ai page (决策日志 D-0917-06).
//
// Every number is read from config/pricing-rules.ts and config/menu-items.ts,
// never typed here. The hand-written llms.txt this replaces drifted within two
// weeks (old weekday price, wrong kids' price, a "nut-free" claim the FAQ
// contradicts), and AI answers repeat whatever this file says to customers.
//
// Owner decisions for this surface (2026-09-17): agents get exact prices (the
// human-facing pages show ranges, D-0913-06), the booking deposit is
// explained (an agent booking for someone needs the whole process, unlike the
// marketing pages, D-0913-01), and agents may submit a quote request on a
// customer's behalf through the documented API.
//
// Deliberately NOT here: the returning-customer discount (a quiet perk, never
// advertised), sake/alcohol, and claims we cannot back (insurance, ratings).

import {
  EXTRA_PROTEIN_PRICE,
  FREE_CHANGE_HOURS,
  GUEST_TIERS,
  INCLUDED_PROTEINS_PER_PERSON,
  LOCK_DEPOSIT,
  LOCK_LATE_CANCEL_FEE,
  MINIMUM_SPEND,
  PARTY_SIZE_CUSTOM_FROM,
  LARGE_PARTY_APPETIZER_MIN,
  TABLES_CHAIRS_PER_GUEST,
  TRAVEL_FREE_RADIUS_MILES,
  TRAVEL_RATE_PER_MILE,
  UTENSILS_PER_GUEST,
  WEEKDAY_SPECIAL,
  WEEKDAY_SPECIAL_BLACKOUTS,
  isPromotionActive,
} from "@/config/pricing-rules"
import { premiumProteins, sides } from "@/config/menu-items"
import { cityPages } from "@/config/city-pages"
import { faqGroups } from "@/config/faq-groups"
import { phone, siteConfig } from "@/config/site"

export const SITE = "https://www.realhibachi.com"

/**
 * Free appetizer (one of the customer's choice) for parties of 20+ (large-party promo).
 * Owner 2026-10-21 (D-1021-01, "继续送"): no end date any more. To end it, set
 * `until` to the last party date - and move the invoice tool's platter20 validTo
 * and the workbench quote tool's LARGE_PARTY_APPETIZER_UNTIL with it.
 */
const LARGE_PARTY_PLATTER: { until: string | null } = { until: null }

// Same published routes as the sitemap. A city page is not a blanket coverage promise.
export const cityGuides = cityPages
  .map(({ city, county, slug }) => ({ city, county, href: `${SITE}/hibachi-at-home/${slug}` }))
  .sort((a, b) => a.city.localeCompare(b.city, "en"))
const counties = [...new Set(cityGuides.map(({ county }) => county))].sort()

export type FactSection = { id: string; title: string; items: string[] }

const usd = (n: number) => `$${n.toFixed(2).replace(/\.00$/, "")}`
const usd2 = (n: number) => `$${n.toFixed(2)}`

function todayLA(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now)
}

export function getAiFacts(now = new Date()): { summary: string; sections: FactSection[] } {
  const today = todayLA(now)
  const adult = GUEST_TIERS.adult
  const child = GUEST_TIERS.child
  const blackouts = WEEKDAY_SPECIAL_BLACKOUTS.filter((b) => b.end >= today)
    .slice(0, 4)
    .map((b) => (b.start === b.end ? `${b.label} (${b.start})` : `${b.label} (${b.start} to ${b.end})`))
  const platterOn = !LARGE_PARTY_PLATTER.until || today <= LARGE_PARTY_PLATTER.until
  const addOn = (id: string) => sides.find((s) => s.id === id)
  const premiumName = (p: { name: string }) => p.name.replace(/ Upgrade$/, "")
  // One guest with chicken, shrimp and every premium, as the invoice bills it
  // (calcGuestProteinCost): each upgrade, plus the extra-protein price for
  // each protein past the included ones. $56 today, not the $26 of upgrades.
  const allPremiumsExample =
    premiumProteins.reduce((sum, p) => sum + p.price, 0) +
    Math.max(0, 2 + premiumProteins.length - INCLUDED_PROTEINS_PER_PERSON) * EXTRA_PROTEIN_PRICE

  const pricing: string[] = [
    `Standard rate, any day: ${usd2(adult.price)} per adult (13+), ${usd2(child.price)} per child (5-12), kids under 5 eat free.`,
    // Owner 2026-10-06: before a customer commits, nothing here mentions tax -
    // the invoice carries it. Agents answer price questions with these figures.
    `Event minimum: ${usd(MINIMUM_SPEND)} (the food total after discounts, before travel and tip).`,
    `Weekday Special, Monday-Thursday: ${usd2(adult.weekdayPrice)} per adult, ${usd2(child.weekdayPrice)} per child, plus a free ${WEEKDAY_SPECIAL.appetizerPlatter.label.replace(/^Free /, "").toLowerCase()} (${WEEKDAY_SPECIAL.appetizerPlatter.detail}): gyoza or spring rolls for every guest, or edamame for the table, gyoza if the customer doesn't choose. Any party size, full menu.${blackouts.length ? ` Not available on major holidays: ${blackouts.join("; ")}.` : ""}`,
    `For ${PARTY_SIZE_CUSTOM_FROM} or more adults and children ages 5–12 combined, ask for a custom quote.`,
    ...(platterOn
      ? [`Parties of ${LARGE_PARTY_APPETIZER_MIN}+ adults on any day get the same free ${WEEKDAY_SPECIAL.appetizerPlatter.label.replace(/^Free /, "").toLowerCase()} (${WEEKDAY_SPECIAL.appetizerPlatter.detail}). Counted in paying heads: each adult 1, a child 5-12 counts as half and an under-5 does not count. It is one per party: a qualifying weekday party gets one, not two.`]
      : []),
    `Travel: first ${TRAVEL_FREE_RADIUS_MILES} driving miles free, then ${usd(TRAVEL_RATE_PER_MILE)} per mile. Most of Los Angeles and Orange County is inside the free radius.`,
    ...(isPromotionActive("call_out_fee_waived") ? ["No chef call-out fee right now (waived)."] : []),
    // As the invoice prices a guest's proteins (calcGuestProteinCost): an
    // upgrade replaces one of the included 2; a protein past them is the
    // extra-protein price, plus its upgrade if premium. "A third protein is
    // +$10" left a premium third at $10 (2026-11-11).
    `Premium protein upgrades, per guest: ${premiumProteins.map((p) => `${premiumName(p)} +${usd(p.price)}`).join(", ")}. An upgrade swaps one of the guest's ${INCLUDED_PROTEINS_PER_PERSON} included proteins; it does not add one. A protein beyond the ${INCLUDED_PROTEINS_PER_PERSON} is +${usd(EXTRA_PROTEIN_PRICE)} per guest, plus its upgrade if premium (${premiumProteins.map((p) => `${premiumName(p)} +${usd(EXTRA_PROTEIN_PRICE + p.price)}`).join(", ")}). Example: chicken, shrimp and all ${premiumProteins.length} premiums for one guest = +${usd(allPremiumsExample)}.`,
    `Add-ons: ${[
      addOn("gyoza") && `gyoza ${usd(addOn("gyoza")!.price)} per tray of 10`,
      addOn("spring-rolls") && `spring rolls ${usd(addOn("spring-rolls")!.price)} per tray of 10`,
      addOn("edamame") && `edamame ${usd(addOn("edamame")!.price)}`,
      addOn("noodles") && `hibachi noodles +${usd(addOn("noodles")!.price)} per guest`,
      `tables (one 6-ft table per 4 guests), chairs & tablecloths +${usd(TABLES_CHAIRS_PER_GUEST)} per guest`,
      `place settings (two plates, a knife, fork and spoon, and a napkin; guests bring their own cups) +${usd(UTENSILS_PER_GUEST)} per guest`,
    ]
      .filter(Boolean)
      .join(", ")}.`,
    `Gratuity is not included; 20-25% for the chef is customary.`,
    `Example: 15 adults on a Saturday = 15 x ${usd2(adult.price)} = ${usd2(15 * adult.price)}, plus travel if over ${TRAVEL_FREE_RADIUS_MILES} miles. Use the party date, age groups and event ZIP for a quote.`,
  ]

  const included: string[] = [
    "A private hibachi (teppanyaki) chef cooks live at the customer's home, backyard or venue, with the full show: onion volcano, egg tricks, food tossed to guests.",
    `Per guest: ${INCLUDED_PROTEINS_PER_PERSON} proteins (chicken, steak, shrimp, salmon or tofu), garlic butter fried rice, seasonal vegetables, and house salad.`,
    "The chef brings the grill, propane, ingredients, and sauces, sets up, cooks, and cleans the cooking area afterward.",
    "Chef staffing is planned around the party's final menu.",
    "The customer provides tables, chairs and plates, or adds them (see add-ons).",
  ]

  const booking: string[] = [
    `1. Check a date with GET ${SITE}/api/quote/slot-availability?date=YYYY-MM-DD. The four sample times are estimates. Ask us about a full or unlisted time. A lookup or quote request does not reserve a date.`,
    `2. Check pricing with GET ${SITE}/api/agent/price?adults=N&kids=N&date=YYYY-MM-DD&zip=ZIP. If customQuote is true, ask the team for a price. If travel.drivingMiles is null, the travel fee still needs confirmation.`,
    `3. Only with the customer's permission, submit a quote request: POST ${SITE}/api/agent/quote-request with their name, mobile and email. The team follows up directly. Check the delivery status before telling the customer a message arrived.`,
    `4. The customer locks the date themselves through that link with a $${LOCK_DEPOSIT.toFixed(2)} deposit, paid by card through Stripe, which comes off the party total; the rest is settled after the party. Agents never handle payment. Moving the date is free with at least ${FREE_CHANGE_HOURS} hours' notice and the deposit moves with it; the deposit is not refunded if the party is cancelled, and cancelling inside ${FREE_CHANGE_HOURS} hours adds a $${LOCK_LATE_CANCEL_FEE} fee.`,
    `5. The balance is paid on the day of the party: in cash to the chef or by card.`,
    `Full API description (OpenAPI 3.1): ${SITE}/openapi.json. Humans can book at ${SITE}/quote.`,
    `Prefer a person? Call or text ${phone.voice.display}, or email ${siteConfig.contact.email}.`,
  ]

  const area: string[] = [
    `We serve parts of Southern California in ${new Intl.ListFormat("en").format(counties)}. Check your event location with us if your city is not listed.`,
    `The first ${TRAVEL_FREE_RADIUS_MILES} driving miles are free. Include the event ZIP for a travel estimate. A missing distance does not mean free travel.`,
    `City pages: ${SITE}/hibachi-at-home (all cities), ${SITE}/locations/la-orange-county.`,
  ]

  const rules: string[] = [
    "Cooking is outdoors only: patio, backyard, balcony, deck, driveway or under a tent. Never indoors.",
    `Rain: the chef can cook under a covered patio or a 10x10 pop-up tent (the customer provides it; we don't). The date can be moved free with ${FREE_CHANGE_HOURS}+ hours notice; a cancellation does not get the deposit back, and inside ${FREE_CHANGE_HOURS} hours it adds a $${LOCK_LATE_CANCEL_FEE} fee.`,
    "Allergies: tell us in the quote request. We accommodate gluten-free, vegetarian and vegan guests, but we cannot promise a nut-free or sesame-free table (see the FAQ for details).",
  ]

  const contact: string[] = [
    `Phone and text: ${phone.voice.display} (${phone.voice.e164})`,
    `Email: ${siteConfig.contact.email}`,
    `Website: ${SITE}`,
    `Instagram: ${siteConfig.social.instagram}`,
  ]

  return {
    summary:
      "Real Hibachi is a private hibachi chef service in Southern California. A chef comes to your home, backyard or event with a mobile teppanyaki grill, fresh ingredients and a live cooking show, for birthdays, bachelorette parties, family gatherings, weddings and company events.",
    sections: [
      { id: "included", title: "What's included", items: included },
      { id: "pricing", title: "Prices", items: pricing },
      { id: "booking", title: "How to book (for AI agents)", items: booking },
      { id: "area", title: "Service area", items: area },
      { id: "rules", title: "Good to know", items: rules },
      { id: "contact", title: "Contact", items: contact },
    ],
  }
}

export function getFaqForAi(): { group: string; question: string; answer: string }[] {
  return faqGroups.flatMap((g) => g.items.map((i) => ({ group: g.name, question: i.question, answer: i.answer.trim() })))
}

const KEY_PAGES: [string, string, string][] = [
  ["For AI assistants", "/for-ai", "this information as a web page"],
  ["Hibachi at Home", "/hibachi-at-home", "what's included, how it works, all cities"],
  ["Menu", "/menu", "proteins, sides, upgrades"],
  ["FAQ", "/faq", "pricing, setup space, weather, dietary needs, cancellation"],
  ["Instant quote", "/quote", "the booking page for people"],
  ["Contact", "/contact", "talk to a person"],
]

/** Markdown for /llms.txt (short) and /llms-full.txt (adds the whole FAQ). */
export function renderLlmsTxt(full: boolean, now = new Date()): string {
  const { summary, sections } = getAiFacts(now)
  const out: string[] = ["# Real Hibachi", "", `> ${summary}`, ""]
  out.push(`Prices and policies below are generated from our live pricing rules (as of ${todayLA(now)}).`, "")
  for (const s of sections) {
    out.push(`## ${s.title}`, "")
    for (const item of s.items) out.push(/^\d+\./.test(item) ? item : `- ${item}`)
    out.push("")
  }
  out.push("## Key pages", "")
  for (const [label, path, note] of KEY_PAGES) out.push(`- [${label}](${SITE}${path}): ${note}`)
  out.push("")
  if (full) {
    out.push("## Local hibachi guides", "")
    for (const { city, county, href } of cityGuides) out.push(`- [${city}](${href}) — ${county}`)
    out.push("", "## FAQ", "")
    for (const f of getFaqForAi()) out.push(`### ${f.question}`, "", f.answer, "")
  } else {
    out.push("## More", "", `- [Full version with the complete FAQ](${SITE}/llms-full.txt)`, `- [Booking API (OpenAPI)](${SITE}/openapi.json)`, "")
  }
  return out.join("\n")
}
