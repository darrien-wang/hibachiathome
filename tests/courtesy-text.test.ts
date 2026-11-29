import { test } from "node:test"
import assert from "node:assert/strict"
import { courtesyOnly, isTapback, isVerificationCode, notAQuestion } from "../lib/courtesy-text"

test("English iMessage reactions are tapbacks", () => {
  assert.equal(isTapback("Liked “See you tomorrow!”"), true)
  assert.equal(isTapback("Loved “Perfect - see you Saturday!”"), true)
  assert.equal(isTapback("Reacted 😂 to “Ha!”"), true)
  assert.equal(isTapback("👍"), true)
})

test("Spanish iPhone reactions are tapbacks too", () => {
  assert.equal(isTapback("Le gustó “Sat, Nov 21 at 5 it is!”"), true)
  assert.equal(isTapback("Le encantó “See you tonight!”"), true)
  assert.equal(isTapback("Se rió de “Ha - thank you!”"), true)
  assert.equal(isTapback("Reaccionó con 😂 a “Ha!”"), true)
  assert.equal(notAQuestion("Le gustó “Here's the link to lock it”"), true)
})

test("Italian iPhone and Android emoji reactions are tapbacks", () => {
  assert.equal(isTapback("Ha aggiunto i punti esclamativi a “Perfect - cash it is. See you Nov 24!”"), true)
  assert.equal(isTapback("Ha messo Mi piace a “See you Saturday!”"), true)
  assert.equal(isTapback("Ha aggiunto un cuore a “Thank you!”"), true)
  assert.equal(isTapback("​❤️​ to “ Palmdale works! For 24 on New Year's Eve it's $1,412.60”"), true)
  assert.equal(isTapback("Ha una domanda: si può fare alle 6?"), false)
})

test("Spanish sentences that only start like a reaction are real messages", () => {
  assert.equal(isTapback("Le gustó mucho la comida, ¿tienen fecha en diciembre?"), false)
  assert.equal(notAQuestion("How many chefs come?"), false)
})

// 2026-11-19: a Lancaster lead's "Hello" (11:59) and "Hi" (12:02) counted as courtesy -
// no inbox line, no ring - and she phoned at 12:03.
test("a bare greeting is the customer opening a conversation, not a courtesy", () => {
  for (const hi of ["Hello", "Hi", "hi!", "Hey", "Heyyy", "Hello Bling", "Hi there", "Hi again", "Good morning", "Good evening!", "Morning"]) {
    assert.equal(courtesyOnly(hi), false, hi)
    assert.equal(notAQuestion(hi), false, hi)
  }
})

test("a greeting in front of a courtesy is still a courtesy, and goodbyes stay quiet", () => {
  for (const thanks of ["Hi, thank you!", "Hello, thanks so much", "Hey sounds good", "Good morning, thank you!", "Good night", "You too!", "Ok thanks", "Perfect"]) {
    assert.equal(courtesyOnly(thanks), true, thanks)
  }
})

// Owner 2026-11-29: four sign-in codes came in while he registered TikTok on
// 213-770-7788, and the phone kept ringing "customer not answered" for each one.
test("a sign-in code a website texts us is not a customer waiting", () => {
  for (const code of [
    "[TikTok] 482913 is your verification code, valid for 5 minutes. To keep your account safe, never forward this code.",
    "G-482913 is your Google verification code.",
    "Your TikTok verification code is: 482913",
    "Your code is 4829",
    "[Instagram] Your login code: 482913",
    "482913 is your one-time passcode. Do not share this code with anyone.",
    "【TikTok】验证码482913，用于手机号注册，5分钟内有效。",
    "Tu código de verificación es 482913",
    // as they actually arrived 11-29, the code already masked out
    "**验证码**",
    "**verification code is:**",
  ]) {
    assert.equal(isVerificationCode(code), true, code)
    assert.equal(notAQuestion(code), true, code)
  }
})

test("a customer talking about a code still reaches a person", () => {
  for (const text of [
    "The gate code is 9713",
    "Gate code #9713, see you at 6!",
    "The security code for the gate is 4512",
    "My Airbnb confirmation code is HMX4829Q",
    "Is there a promo code?",
    "I never got the verification code for the party page",
    "Can you text me at 213-770-7788 about the code?",
  ]) {
    assert.equal(isVerificationCode(text), false, text)
    assert.equal(notAQuestion(text), false, text)
  }
})
