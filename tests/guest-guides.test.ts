import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { blogPosts as stories } from "../config/blog-posts"
import { guestGuides, guideTopics } from "../config/guest-guides"
import { getBlogPost, getBlogPosts } from "../lib/blog"
import sitemap from "../app/sitemap"
import { guideQuery, matchesGuide } from "../lib/guest-guide-search"

function answer(slug: string) {
  const post = getBlogPost(slug)
  assert.ok(post && "sections" in post, slug)
  return [post.excerpt, ...post.sections.map(s => s.text)].join(" ")
}

test("Every story and short guide has a distinct URL and is retrievable", () => {
  const all = getBlogPosts()
  assert.equal(all.length, stories.length + guestGuides.length)
  assert.equal(new Set(all.map(p => p.slug)).size, all.length)
  for (const post of [...stories, ...guestGuides]) assert.equal(getBlogPost(post.slug), post)
  assert.equal(getBlogPost("no-such-guide"), undefined)
})

test("Each guide has a searchable question, original answer, local image and working related article", () => {
  assert.equal(new Set(guestGuides.map(p => p.title)).size, guestGuides.length)
  for (const guide of guestGuides) {
    assert.ok(guideTopics.includes(guide.category))
    assert.match(guide.title, /\?$/)
    assert.ok(guide.excerpt.trim() && guide.sections.length)
    assert.ok(existsSync("public" + guide.coverImage), guide.coverImage)
    assert.match(guide.next.href, /^\/[a-z]/)
    assert.notEqual(guide.related, guide.slug)
    assert.ok(getBlogPost(guide.related), guide.related)
    assert.doesNotMatch(answer(guide.slug), /our own employees|in-house chefs|chef.s name|\/pay\/|\/d\/|https?:\/\//i)
  }
})

test("A dinner for 12 finds tables without matching vegetables or $120", () => {
  const query = guideQuery("How many tables for 12?")
  assert.ok(matchesGuide("Three tables for 12 guests", query))
  assert.ok(!matchesGuide("Vegetables and rice, ages 5–12", query))
  assert.ok(!matchesGuide("Tables and chairs cost $120", query))
  assert.ok(matchesGuide("Lobster tail", guideQuery("how much is lobst")))
  assert.ok(matchesGuide("Children", guideQuery("  ")))
})

test("Sitemap includes each blog page once and uses the latest post date for the index", async () => {
  const pages = await sitemap()
  const root = "https://www.realhibachi.com/blog"
  const posts = getBlogPosts()
  for (const url of [root, ...posts.map(p => root + "/" + p.slug)]) {
    assert.equal(pages.filter(p => p.url === url).length, 1, url)
  }
  const last = pages.find(p => p.url === root)?.lastModified
  assert.ok(last)
  assert.equal(new Date(last).getTime(), Math.max(...posts.map(p => Date.parse(p.date))))
})

test("Standard dinner examples distinguish subtotal, rentals and final minimum", () => {
  const small = answer("hibachi-at-home-small-group-minimum")
  assert.match(small, /\$479\.20.*\$559\.20.*\$599\.00/)
  assert.match(answer("hibachi-at-home-kids-prices"), /\$29\.90.*\$658\.80/)
  for (const slug of ["hibachi-protein-choices-upgrades", "hibachi-party-guest-count-changes"]) {
    assert.match(answer(slug), /each adult and each child ages 5–12/)
  }
  assert.match(answer("hibachi-tables-chairs-place-settings"), /3 six-foot.*\$120.*\$180/)
})

test("Upgrading a protein, adding a third and paying for a drive are different calculations", () => {
  assert.match(answer("hibachi-protein-choices-upgrades"), /\$12.*\$10.*\$12.*\$22/)
  assert.match(answer("hibachi-chef-travel-fee"), /75 miles.*25 miles.*\$25\.00.*once/)
})
