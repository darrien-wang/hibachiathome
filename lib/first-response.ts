// The machine's share of the first response (owner 2026-10-07: "交给机器").
//
// Pure helpers for app/api/admin/lead-watch: the wording of template A (the
// price, when the site's automatic quote never went out) and template B (sent
// after the site's automatic quote), the pre-party contact texts, and the
// wall-clock arithmetic they need. Nothing here touches the network, so the
// rules are unit-tested in tests/first-response.test.ts and every change to
// the wording or the thresholds is a visible diff.

import { FULL_SETUP_PER_GUEST, TABLES_CHAIRS_PER_GUEST, TRAVEL_FREE_RADIUS_MILES, calcSimpleEstimate } from "@/config/pricing-rules"
import { minimumNote, partyLine } from "@/lib/landing-quote-text"
import { cityForZip } from "@/lib/zip-city"

const PT = "America/Los_Angeles"

/** Milliseconds to add to a UTC instant to get the PT wall clock at that instant (negative). */
export function ptOffsetMs(instantMs: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: PT,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instantMs))
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value)
  const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"))
  return wall - Math.floor(instantMs / 1000) * 1000
}

/**
 * orders.event_start is the PT wall clock stored as if it were UTC (the whole
 * pipeline does this - see components/admin/workbench/helpers.ts). This is the
 * real instant that wall time names, so "hours until the party" can be computed.
 */
export function wallToInstant(wallIso: string): number {
  const guess = Date.parse(wallIso)
  if (Number.isNaN(guess)) return NaN
  // Two passes so the offset is read at the instant itself, not at the guess
  // (only matters within hours of a DST change).
  const first = guess - ptOffsetMs(guess)
  return guess - ptOffsetMs(first)
}

/** The inverse: a real instant as the wall-clock-as-UTC ISO string the orders table uses. */
export function instantToWallIso(instantMs: number): string {
  return new Date(instantMs + ptOffsetMs(instantMs)).toISOString()
}

/** PT calendar date (YYYY-MM-DD) of a real instant. */
export function ptDate(instantMs: number): string {
  return new Date(instantMs + ptOffsetMs(instantMs)).toISOString().slice(0, 10)
}

/** "Sat, Oct 18" from "2026-10-18". */
export function shortDate(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate)
  if (!m) return ""
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  })
}

/** "6 PM" / "6:30 PM" from the wall-clock fields of event_start. */
export function wallTime(wallIso: string): string {
  const d = new Date(wallIso)
  if (Number.isNaN(d.getTime())) return ""
  const h = d.getUTCHours()
  const min = d.getUTCMinutes()
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12}${min ? `:${String(min).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`
}

// ---------------------------------------------------------------------------
// Template B - after the automatic quote (leads templates.md, first messages).
//
// 2026-10-08 (owner, D-1008-02): the question is the occasion, not the date or
// the start time. Leads 10-01~07 answered the machine's "which date are you
// looking at?" at 20% inside 24 h against 52% the week before, across Google,
// Meta and free alike; the handwritten first lines that worked asked what the
// party was for. One fact (the date is open, when they gave one) + one easy
// question. The 4 PM / 7 PM choice comes later, from a person.

export type QuoteFollowUpInput = {
  adults: number
  kids: number
  /** YYYY-MM-DD the customer picked on the page, if any. */
  eventDate?: string | null
  /** cityName from the quote card ("Palm Springs", "92270", "LA & Orange County"...). */
  city?: string | null
  /** Today's PT date, YYYY-MM-DD. */
  todayPt: string
  /** The quote is the page's leave-beacon with the card defaults (15 adults, no date): the count is
   *  the page's, not the customer's, so the text must not repeat it (10-10 310-480-5898 got "your
   *  quote for 15" the same minute their real 13 + 4 for Dec 26 arrived). */
  numberUnknown?: boolean
  /** D-1121-04 test arm (dateAskArm): an undated quote asks for the day instead of the occasion. */
  askDate?: boolean
}

/** `pastDate`: the page sent a day already behind us, and the text asks for the real one (lead-watch files it as "B_past_date"). */
export type QuoteFollowUpPlan = { send: true; text: string; dated: boolean; pastDate?: true } | { send: false; reason: string }

/** Large parties get the E-type treatment from a person (per-head quote, "3-chef party"). */
export const LARGE_PARTY_ADULTS = 61
/** Inside this many days "that date's open on our end" needs a person to check the calendar first. */
export const QUOTE_FOLLOW_UP_MIN_DAYS = 2

// D-1121-04 (owner 2026-11-21, 「同意试」): paid leads that left no date answer 35% and book 7%, against 54% and
// 19% for those with one, so a split test asks half of the undated ones for the day instead of the occasion.
// Same opening line, only the question differs. Only Google and Meta ads leads are in it; a dated quote is not.
// The split is the phone's second-to-last digit: the last digit already splits D-1030-09 (to 11/27) and the
// two tests must not overlap. Odd -> the date ("B_date"), even -> the occasion (plain "B").
// History (D-1008-02): the machine's "which date are you looking at?" got 20% inside 24 h on 10-01..07 against
// 52% the week before - a before/after, not a split. This one settles it.
export const DATE_ASK_TEST = "D-1121-04"
export const DATE_ASK = "Do you have a date in mind, or are you still choosing between a couple of weekends?"
export const DATE_ASK_CHANNELS: readonly string[] = ["google_ads", "meta_ads"]

/** The D-1121-04 arm for an undated paid lead: "date" on an odd second-to-last digit, else "occasion". */
export function dateAskArm(phone: string | null | undefined): "date" | "occasion" | null {
  const d = String(phone ?? "").replace(/\D/g, "")
  if (d.length < 10) return null
  return Number(d[d.length - 2]) % 2 === 1 ? "date" : "occasion"
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000)

export function quoteFollowUpPlan(i: QuoteFollowUpInput): QuoteFollowUpPlan {
  const adults = Math.max(0, Math.round(Number(i.adults) || 0))
  const kids = Math.max(0, Math.round(Number(i.kids) || 0))
  const guests = adults + kids
  if (guests <= 0) return { send: false, reason: "no_guests" }
  if (adults >= LARGE_PARTY_ADULTS) return { send: false, reason: "large_party" }
  const date = i.eventDate && /^\d{4}-\d{2}-\d{2}$/.test(i.eventDate) ? i.eventDate : ""
  const place = placeName(i.city)
  // Owner 2026-10-29 (leads voice.md): no em dash, no 👋, no "your 15" for a
  // headcount, the date the way a person says it. Full stops, one question.
  const head = "Hi, it's Rowling from Real Hibachi."
  if (date) {
    const days = daysBetween(i.todayPt, date)
    // A day already behind us is no party date. 2026-11-26 (aaae5f5b): a quote for 30 came in at 09:33 with
    // Nov 13 on it. The machine used to hand that to a person and tell nobody, and the customer heard
    // nothing for 33 minutes, until the owner's App rang. Say what the form sent and ask for the real day;
    // it is not a D-1121-04 lead (the test is for quotes with no date).
    if (days < 0) {
      const sent = new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })
      const quote = i.numberUnknown ? "Saw your quote." : `Saw your quote for ${guests}${place ? ` in ${place}` : ""}.`
      return { send: true, text: `${head} ${quote} The form sent us ${sent}, which has already passed. What date are you planning for?`, dated: false, pastDate: true }
    }
    if (days < QUOTE_FOLLOW_UP_MIN_DAYS) return { send: false, reason: "date_within_48h" }
  }
  const ask = !date && i.askDate ? DATE_ASK : "What's the celebration?"
  if (i.numberUnknown) return { send: true, text: `${head} Saw your quote. ${ask}`, dated: false }
  const text = date
    ? `${head} ${spokenDate(date, i.todayPt)} is open for the ${guests} of you${place ? ` in ${place}` : ""}. ${ask}`
    : `${head} Saw your quote for ${guests}${place ? ` in ${place}` : ""}. ${ask}`
  return { send: true, text, dated: Boolean(date) }
}

/**
 * A date the way it is said in a text: "Saturday the 18th" when it is within
 * the next two weeks (the month is understood), "Saturday, Oct 18" beyond that.
 */
export const SPOKEN_DATE_NEAR_DAYS = 14
export function spokenDate(isoDate: string, todayPt: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate)
  if (!m) return ""
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  const weekday = d.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })
  const days = daysBetween(todayPt, isoDate)
  if (days >= 0 && days <= SPOKEN_DATE_NEAR_DAYS) return `${weekday} the ${ordinal(Number(m[3]))}`
  return `${weekday}, ${d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`

/**
 * A town the customer would say themselves, or "" - the quote card's cityName
 * is sometimes a ZIP, a region label or lower case ("irvine").
 */
export function placeName(city: string | null | undefined): string {
  const c = (city ?? "").trim()
  if (!c || !/^[A-Za-z][A-Za-z .'-]*$/.test(c)) return ""
  if (/^(southern california|socal|california|los angeles county|orange county)$/i.test(c)) return ""
  // "la", "oc", "sd": a two-letter place is an abbreviation, not a name to capitalize.
  if (/^[a-z]{2}$/i.test(c)) return c.toUpperCase()
  return c.replace(/(^|[\s'-])([a-z])/g, (_m, sep: string, ch: string) => sep + ch.toUpperCase())
}

/**
 * Template A's price and travel wording (lead-watch). Small parties land on
 * the $599 minimum both nights, and "$599.00 Fri-Sun or $599.00 Mon-Thu" reads
 * like a typo (2026-10-15 Daisy). A region label ("Southern California",
 * "LA & Orange County") is not an address, so it cannot promise "no travel fee".
 */
export function templateAWording(i: { weekend: string; weekday: string; travel: number; city: string | null | undefined }): {
  where: string
  price: string
  travelSms: string
  travelEmail: string
} {
  const town = placeName(i.city)
  const price = i.weekend === i.weekday ? `${i.weekend} any day of the week` : `${i.weekend} Fri-Sun or ${i.weekday} Mon-Thu`
  // Travel goes by the party's address, counted from our West Covina location
  // (owner 2026-11-21, same wording as the landing quote): the town the card
  // priced is not the address, so it never promises "no travel fee".
  const travelSms =
    i.travel > 0
      ? `, plus about $${i.travel} travel from our West Covina location`
      : `, and travel is free within ${TRAVEL_FREE_RADIUS_MILES} miles of our West Covina location`
  const travelEmail =
    i.travel > 0
      ? `- Travel${town ? ` to ${town}` : ""}: about $${i.travel} from our West Covina location, confirmed from your address.`
      : `- Travel: free within ${TRAVEL_FREE_RADIUS_MILES} miles of our West Covina location, then $1 a mile - we confirm it from your address.`
  return { where: town ? ` in ${town}` : "", price, travelSms, travelEmail }
}

/** What the landing card's contact step stored (lead_touchpoints landing_contact). */
export type LandingContactPayload = {
  adults?: number
  kids?: number
  cityName?: string
  travelFee?: number
  eventDate?: string
}

/** What the site's contact form stored (lead_touchpoints contact_form, written through lib/leads.ts). */
export type ContactFormPayload = {
  eventDate?: string
  guestCount?: string | number
  cityOrZip?: string
  message?: string
}

/**
 * Why a machine-written first text does not fit a lead who wrote the site's
 * contact form, or null when there is no form. Template A answers a visitor
 * who left only a number and an email on the estimator card: it quotes the
 * card's party and asks for the date. Template B follows the site's automatic
 * quote. Neither has read the form. 2026-11-12 Victoria left her number on the
 * home estimator (the card's default 15 adults, no date) and 95 seconds later
 * wrote the contact form: 25 guests, Dec 18, 90275, "Outdoor". Fourteen minutes
 * on she was texted "For 15 adults it's $898.50 Fri-Sun or $823.50 Mon-Thu ...
 * What date are you thinking?". What a customer wrote is answered by a person,
 * with the customer's own date and count; the reason says what the form holds,
 * so the desk sees it without opening the lead.
 */
export function contactFormMisfit(form: ContactFormPayload | null | undefined): string | null {
  if (!form) return null
  const count = String(form.guestCount ?? "").trim()
  const date = String(form.eventDate ?? "").trim()
  const said = [
    count ? `${count} guest${count === "1" ? "" : "s"}` : "",
    /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "",
    String(form.cityOrZip ?? "").trim(),
    String(form.message ?? "").trim() ? "a message" : "",
  ].filter(Boolean)
  return `wrote the contact form${said.length ? `: ${said.join(", ")}` : ""}`
}

const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/**
 * Template A: the price, texted and mailed by lead-watch to a lead whose
 * automatic quote never went out. When the minimum is the price on both nights
 * it says so - "For 1 adults ... it's $599.00" reads as $599 a head (the
 * landing quote's Susan Romero, 2026-10-22). A party whose Fri-Sun price is
 * above the minimum ("$628.90 Fri-Sun or $599.00 Mon-Thu" for 10 adults and a
 * kid) cannot be read that way and gets no note.
 */
export function templateAMessage(p: LandingContactPayload): { sms: string; emailSubject: string; emailText: string } {
  const adults = Math.max(1, Math.round(Number(p.adults) || 15))
  const kids = Math.max(0, Math.round(Number(p.kids) || 0))
  const typed = (p.cityName ?? "").trim()
  const city = cityForZip(typed) || typed // "92201" -> "Indio"
  const travel = Math.max(0, Math.round(Number(p.travelFee) || 0))
  const weekendEst = calcSimpleEstimate({ adults, kids, weekdaySpecial: false })
  const weekend = weekendEst.total
  const weekday = calcSimpleEstimate({ adults, kids, weekdaySpecial: true }).total
  const guests = partyLine(adults, kids)
  // Priced without travel, so the note never says "plus travel": the travel
  // fee is its own phrase here.
  const minimum = minimumNote(weekendEst, adults + kids)
  const { where, price, travelSms, travelEmail } = templateAWording({ weekend: money(weekend), weekday: money(weekday), travel, city })
  // Wording per leads voice.md (owner 2026-10-29): full stops, no parenthesis.
  const sms =
    `Hi, it's Rowling from Real Hibachi. Our system was supposed to text you a price and didn't, sorry. ` +
    // Listed price only: nothing about tax or payment method is brought up
    // before the booking is confirmed (owner 2026-10-06); the invoice and the
    // pay page carry the itemised bills.
    `For ${guests}${where} it's ${price}${travelSms}. ` +
    `Each guest gets 2 proteins, fried rice, veggies, salad and the chef show. ${minimum ? `That's ${minimum}. ` : ""}What date are you thinking?`
  const emailText = [
    "Hi there,",
    "",
    "Rowling here from Real Hibachi. You left your number and email on our site a few minutes ago and our system should have texted you a price right away. It didn't, sorry about that. Here it is:",
    "",
    `- ${guests}, Fri-Sun: ${money(weekend)} total`,
    `- Same party Mon-Thu: ${money(weekday)} (+ a free appetizer of your choice: gyoza, edamame or spring rolls)`,
    ...(minimum ? [`- That's ${minimum}.`] : []),
    travelEmail,
    "- Includes 2 proteins per guest, fried rice, veggies, salad and the chef show. Kids 5-12 are $29.90, under 5 eat free.",
    `- Tables, chairs & linens are $${TABLES_CHAIRS_PER_GUEST} a guest if you need them, plates & silverware $${FULL_SETUP_PER_GUEST - TABLES_CHAIRS_PER_GUEST} - or use your own.`,
    "",
    "What date are you thinking?",
    "",
    "Rowling",
    "Real Hibachi - (213) 770-7788",
    "",
  ].join("\n")
  return { sms, emailSubject: `Your hibachi quote${city ? ` for ${city}` : ""}`, emailText }
}

// ---------------------------------------------------------------------------
// Pre-party contact (owner 2026-10-07): a booked customer we have not heard
// from must be reached before the party - the day before at the latest, or
// the party may not happen. The machine sends the first two texts; a person
// takes over (calls) when those go unanswered.

/** Hours before the party at which each step happens. */
export const PARTY_CONTACT_FIRST_TEXT_H = 72
export const PARTY_CONTACT_FLAG_H = 48
export const PARTY_CONTACT_URGENT_H = 24
/**
 * How far back a text from the customer, or a call that connected, counts as having heard from them
 * (owner 2026-12-14). It was "since the 72-hour window opened": Andrew phoned to confirm and texted
 * twice four days out, and still got "Please reply YES if everything's still set" (2026-12-11).
 * Five days before the party is two days before that window.
 */
export const PARTY_CONTACT_RECENT_H = 120
/** A brand-new order just got the lock confirmation; do not text it again within this long. */
export const PARTY_CONTACT_MIN_ORDER_AGE_MS = 2 * 3600_000

// Texts and email are signed Rowling from 2026-10-09 17:20 PT (owner: "接下来所有的新订单");
// customers who were already talking to us know the texts as Bling and keep
// that name - the owner: "之前跟进的就还是保持原样". The lead's first contact
// decides, not the order date: an old conversation that books next week is
// still Bling's.
export const ROWLING_FROM = "2026-10-10T00:20:00Z"
export function textSignerFor(firstContactAt: string | null | undefined): "Bling" | "Rowling" {
  const t = firstContactAt ? Date.parse(firstContactAt) : NaN
  return Number.isFinite(t) && t < Date.parse(ROWLING_FROM) ? "Bling" : "Rowling"
}

export type PartyContactInput = {
  /** Who the texts are signed by for this customer (textSignerFor); Rowling when unknown. */
  signer?: "Bling" | "Rowling"
  customerName?: string | null
  /** orders.event_start (wall clock stored as UTC). */
  eventStart: string
  address?: string | null
  /** Real "now", for today/tomorrow wording. */
  now: number
}

const firstName = (name: string | null | undefined) => {
  const n = (name ?? "").trim().split(/\s+/)[0] ?? ""
  return /^[A-Za-z][A-Za-z'.-]*$/.test(n) ? n : ""
}

const shortAddress = (address: string | null | undefined) => {
  const a = (address ?? "").replace(/\s+/g, " ").trim()
  // Street line only - the ZIP and state are noise in a text.
  return a.split(",")[0]?.trim() ?? ""
}

/** 72h: the confirmation text. Wording per leads voice.md (owner 2026-10-29). */
export function partyContactFirstText(i: PartyContactInput): string {
  const name = firstName(i.customerName)
  const when = `${spokenDate(i.eventStart.slice(0, 10), ptDate(i.now))} at ${wallTime(i.eventStart)}`
  const where = shortAddress(i.address)
  return (
    `Hi${name ? ` ${name}` : ""}, it's ${i.signer ?? "Rowling"} from Real Hibachi. Your party is ${when}${where ? ` at ${where}` : ""}. ` +
    `Please reply YES if everything's still set, or let me know what changed.`
  )
}

/** 24h: the second text, one day out, when the first went unanswered. */
export function partyContactSecondText(i: PartyContactInput): string {
  const name = firstName(i.customerName)
  const sameDay = ptDate(i.now) === i.eventStart.slice(0, 10)
  const where = shortAddress(i.address)
  return (
    `Hi${name ? ` ${name}` : ""}, it's ${i.signer ?? "Rowling"}. Just making sure we're set for ${sameDay ? "today" : "tomorrow"} at ${wallTime(i.eventStart)}${where ? ` at ${where}` : ""}. ` +
    `Could you reply so I know you got this?`
  )
}

export type PartyContactStage = "wait" | "first_text" | "flag_48h" | "urgent_24h" | "past"

/**
 * Which step is due for an order, given what already happened. `reached`
 * short-circuits everything: a customer who texted since the window opened
 * needs no confirmation and nobody is bothered.
 */
export function partyContactStage(p: { hoursLeft: number; sentFirst: boolean; sentSecond: boolean; reached: boolean }): PartyContactStage {
  if (p.reached) return "wait"
  if (p.hoursLeft <= 0) return "past"
  if (p.hoursLeft > PARTY_CONTACT_FIRST_TEXT_H) return "wait"
  if (!p.sentFirst) return "first_text"
  if (p.hoursLeft <= PARTY_CONTACT_URGENT_H) return "urgent_24h"
  if (p.hoursLeft <= PARTY_CONTACT_FLAG_H) return "flag_48h"
  return "wait"
}

// ---- an hour into the party: the bill text (owner 2026-10-24) ---------------
// "party 预定时间开始后的 1 个小时，就自动发个 invoice 短信，方便后续用户结账".
// One text per order with its own /pay link - the card price for the party's
// address and the gratuity buttons on one page. Cash to the chef stays the
// usual way and the text says so.

/** How long after the start the bill text goes out. */
export const PARTY_BILL_AFTER_MS = 60 * 60_000
/** No later than this after the start: a late run, or the first run after a deploy, leaves old parties alone. */
export const PARTY_BILL_LATEST_MS = 4 * 3600_000

/** Is the bill text due for this order now? Only while something is owed, and only once. */
export function partyBillDue(p: { startMs: number; now: number; balanceDueCents: number | null | undefined; sent: boolean }): boolean {
  if (p.sent || !Number.isFinite(p.startMs)) return false
  if (!(Number(p.balanceDueCents) > 0)) return false
  const since = p.now - p.startMs
  return since >= PARTY_BILL_AFTER_MS && since < PARTY_BILL_LATEST_MS
}

/** The order's own pay page (app/pay). */
export const payUrlFor = (orderId: string) => `https://www.realhibachi.com/pay?o=${orderId}`

/** The bill text, signed like the pre-party texts (textSignerFor). Never says "optional" (D-1023-01). */
export function partyBillText(i: { signer?: "Bling" | "Rowling"; customerName?: string | null; payUrl: string }): string {
  const name = firstName(i.customerName)
  return (
    `Hi${name ? ` ${name}` : ""}, it's ${i.signer ?? "Rowling"} from Real Hibachi. Hope the party's going well. ` +
    `Whenever you're ready to settle up, your bill is here and you can pay by card: ${i.payUrl} ` +
    `Cash to your chef works too.`
  )
}
