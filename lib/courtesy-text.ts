// "Amazing - thank you so much!!" is not a question.
//
// The phone app already refused to ring for texts like that; the lead-watch
// sweep did not, so a booked customer's thank-you sat in the "waiting for a
// reply" list for hours and came back every renotify window (Diana Lai,
// 2026-09-24). Both now read the same rule from here — the phone and the
// sweep should never disagree about whether a customer is owed an answer.
//
// Two different jobs, deliberately kept apart:
//   - this file drops texts that say NOTHING ("thanks!", "sounds good")
//   - a lead on hold drops texts that say "the ball is mine, not yours"
//     ("will get back to you soon")
// The first version of this did both, by matching a courtesy word at the
// START of the message. That swallowed "Awesome, currently towards the 8th
// but getting a poll" — a customer telling us which date she was leaning
// toward — so the rule now has to hold for every word, not just the first.

const ACTION_WORDS =
  /\b(cancel|cancell|change|reschedul|refund|move|update|remove|address|deposit|balance|pay|price|quote|cost|guest|people|person|sake|chef|arriv|late|earl|confirm|availab|menu|allerg|vegetarian|table|chair|park|invoice|receipt|call me|text me|tomorrow|tonight|today)\w*/i
const QUESTION_WORDS = /^(when|how|what|which|where|who|can|could|would|do|does|is|are|will)\b/i

// Words that carry no information on their own. Note what is NOT here:
// "yes", "yeah", "sure", "no" — those are ANSWERS, often the most important
// message in a thread ("Yes, lock it in"), and must always reach a person.
const COURTESY = new Set([
  "ok", "okay", "k", "kk", "got", "it", "thanks", "thank", "thx", "ty", "ty!",
  "perfect", "great", "awesome", "cool", "nice", "sweet", "excellent", "fantastic",
  "lovely", "wonderful", "amazing", "super", "sounds", "good", "sound",
  "no", "problem", "np", "worries", "paid", "done", "see", "ya", "bye",
  "night", "goodnight", "morning", "love", "excited", "appreciate", "appreciated",
  "looking", "forward", "gracias", "welcome", "cheers", "ditto", "same",
])
const FILLER = new Set([
  "a", "an", "the", "and", "but", "so", "to", "for", "of", "that", "this",
  "you", "u", "your", "i", "im", "we", "my", "me", "us", "too", "very",
  "much", "really", "all", "then", "again", "hi", "hello", "hey", "yo",
  "guys", "man", "dear", "bling", "again!", "on", "in", "at", "with", "soon",
  // 2026-09-24: "Perfect. Thank you so much. That is very helpful!" rang the
  // owner's phone every few minutes. Copulas and "helpful" carry nothing on
  // their own; anything with real content still trips ACTION_WORDS first.
  "is", "was", "were", "be", "been", "helpful", "help", "helps", "helped",
  "everything", "great!", "ok!",
])

// A bare greeting is the customer opening a conversation and waiting for us,
// not a courtesy. 2026-11-19: a Lancaster lead texted "Hello" at 11:59 and "Hi"
// at 12:02; both read as "nothing to answer" ("hi" and "hello" are filler), so
// no inbox line and no ring, and she phoned at 12:03. "hi" stays filler inside
// a longer text ("Hi, thank you!" is still a thank-you); a text that is ONLY a
// greeting - "Hi", "Hello Bling", "Heyyy", "Good morning" - needs an answer.
// "Good night" is a goodbye, and "you too" answers ours: both stay courtesy.
const GREETING_WORD = /^(h+i+|h+e+l+o+|h+e+y+|yo+|hiya|heya)$/
const GREETING_DAYPART = new Set(["morning", "afternoon", "evening"])
const GREETING_EXTRA = new Set(["good", "there", "again", "bling", "rowling", "guys", "team", "everyone", "all", "man", "dear"])

function greetingOnly(words: string[]): boolean {
  if (!words.some((w) => GREETING_WORD.test(w) || GREETING_DAYPART.has(w))) return false
  return words.every((w) => GREETING_WORD.test(w) || GREETING_DAYPART.has(w) || GREETING_EXTRA.has(w))
}

/**
 * True when a customer text is pure courtesy and needs no answer — every
 * single word has to be courtesy or filler, so anything with real content
 * still reaches a person.
 */
export function courtesyOnly(body: string): boolean {
  const t = (body ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s?]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (!t) return true
  if (t.includes("?")) return false
  if (ACTION_WORDS.test(t) || QUESTION_WORDS.test(t)) return false
  const words = t.split(" ").filter(Boolean)
  if (words.length > 12) return false
  if (greetingOnly(words)) return false
  return words.every((w) => COURTESY.has(w) || FILLER.has(w))
}

/**
 * An iMessage reaction ("Liked ...", "Loved ...", "Emphasized ..."), or a bare
 * thumbs-up. Owner 2026-09-25: this is the ONLY inbound that gets no reply at
 * all - it is a gesture, not a message, and answering one reads as strange.
 * Everything else, including a plain "thanks!", gets a one-line courtesy close
 * so the customer's text is never the last word in the thread (leads skill
 * 1.04). So courtesyOnly() means "do not ring the phone", NOT "do not answer".
 */
export function isTapback(body: string): boolean {
  const b = (body ?? "").trim()
  if (/^(liked|loved|laughed at|emphasized|disliked|questioned|reacted)\s/i.test(b)) return true
  // The same reactions from a Spanish iPhone ("Le gustó “…”" - 818-800, 2026-10-17,
  // sat in the inbox as an unanswered text). Many of our customers text in
  // Spanish; only the reaction prefix followed by a quote counts.
  if (/^(le gust[oó]|no le gust[oó]|le encant[oó]|le dio risa|se ri[oó] de|enfatiz[oó]|destac[oó]|cuestion[oó]|reaccion[oó])\s.*[“"«]/i.test(b)) return true
  // An Italian iPhone ("Ha aggiunto i punti esclamativi a “…”" - Susan Bell,
  // 2026-10-22) and the Android/RCS form "❤️ to “…”" (562-966, same day).
  if (/^ha (aggiunto|messo|riso|reagito|evidenziato)\s.*[“"«]/i.test(b)) return true
  if (/^[\p{Extended_Pictographic}\u{FE0F}\u{200B}\u{200D}\s]+\s(to|a)\s+[“"«]/u.test(b)) return true
  // a bare thumbs-up, with or without a skin tone / variation selector
  return /^\u{1F44D}[\u{1F3FB}-\u{1F3FF}]?\u{FE0F}?[\s.!]*$/u.test(b)
}

// A sign-in or sign-up code that a site texts to our number, not a customer
// (owner 2026-11-29: he registered TikTok on 213-770-7788 and four codes came
// in; each one sat in the inbox as a customer nobody had answered, and the
// phone kept ringing「验证码app就不要提醒客服没回了 现在一直重复响」).
// Kept narrow on purpose: a customer's "the gate code is 9713" (Jigisha,
// 2026-11-28), "the security code for the gate", an Airbnb "confirmation
// code", "is there a promo code?" or "I never got the verification code" must
// still reach a person. So it takes the wording these services use AND the
// code itself (a run of 4-8 digits standing on its own, not part of a phone
// number) - a customer asking about a code does not send one.
const VERIFICATION_CODE = [
  // "123456 is your TikTok verification code", "G-123456 is your Google verification code"
  /\b(verification|verify|login|log-in|sign[- ]?in|sign[- ]?up|authentication|one[- ]time|otp|2fa)\s+(code|pin|passcode)\b/i,
  // "Your code is 123456", "[Brand] Your login code: 4821" - a customer never tells us what "your" code is
  /^\W*(\[[^\]]{1,30}\]\s*)?your\s+(\w+\s+){0,2}code\s*(is|:)/i,
  /\b(do not|don't|never)\s+(share|forward)\s+(this|the|your)\s+(code|pin|passcode)\b/i,
  /验证码|校验码|动态码|动态密码|登录码/,
  /\bc[oó]digo\s+de\s+(verificaci[oó]n|seguridad|acceso)\b/i,
]
const LONE_CODE = /(^|\D)\d{4,8}(\D|$)/
// What reaches us is sometimes already masked, the code taken out: "**验证码**" from
// (409) 752-6784 and "**verification code is:**" from 22395 (2026-11-29, the phone
// showed exactly that). No digits left, so it is recognised by the mask itself -
// a customer does not wrap a whole text in ** **.
const MASKED_CODE = /^\*\*[^*]{0,40}(验证码|校验码|verification code|security code|login code|passcode|one-time code)[^*]{0,40}\*\*$/i

/** A text a website sends with a one-time code: nobody answers it, and it is no customer. */
export function isVerificationCode(body: string): boolean {
  const b = (body ?? "").trim()
  if (MASKED_CODE.test(b)) return true
  return LONE_CODE.test(b) && VERIFICATION_CODE.some((re) => re.test(b))
}

/** Tapbacks ("Liked …"), STOP, a bare "cancel" and sign-in codes are not questions either. */
export function notAQuestion(body: string): boolean {
  const b = (body ?? "").trim()
  if (isTapback(b)) return true
  if (/^(stop|unsubscribe)$/i.test(b)) return true
  // A bare "cancel" is an opt-out (2026-09-22, 用户定): nobody replies to it.
  if (/^(please\s+)?cancel(l?ed)?(\s+(it|this|that|please|the party|my party))?[.!\s]*$/i.test(b)) return true
  if (isVerificationCode(b)) return true
  return courtesyOnly(b)
}
