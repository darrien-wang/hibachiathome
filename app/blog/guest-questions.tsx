"use client"

import { useState } from "react"
import Link from "next/link"
import { ArrowUpRight, Search } from "lucide-react"
import { guideQuery, matchesGuide } from "@/lib/guest-guide-search"

type Topic = { category: string; items: { title: string; slug: string; terms: string }[] }

export default function GuestQuestions({ topics }: { topics: Topic[] }) {
  const [query, setQuery] = useState("")
  const words = guideQuery(query)
  const filtered = topics.map(({ category, items }) => ({
    category,
    items: items.filter(({ terms }) => matchesGuide(terms, words)),
  })).filter(topic => topic.items.length)
  const count = filtered.reduce((n, topic) => n + topic.items.length, 0)

  return (
    <section aria-label="Search party questions" className="mt-6">
      <div className="relative mx-auto max-w-xl">
        <Search className="absolute left-5 top-1/2 -translate-y-1/2 text-flame-700" size={20} aria-hidden />
        <input
          type="search"
          aria-label="Search short guides"
          aria-controls="party-questions"
          className="h-14 w-full rounded-full border border-ink/20 bg-white pl-14 pr-6 text-base text-ink shadow-sm placeholder:text-clay-600 focus:border-flame-700 focus:outline-none focus:ring-2 focus:ring-flame-700/30"
          placeholder="Try tables, lobster or rain"
          value={query}
          onChange={event => setQuery(event.target.value)}
        />
      </div>
      <div aria-live="polite" className="mt-3 text-center text-sm text-clay-700">
        {words.length > 0 && (count ? `${count} ${count === 1 ? "answer" : "answers"}` : "No matching guides. Try a shorter search.")}
        {words.length > 0 && <button type="button" className="ml-3 font-bold text-flame-700 underline" onClick={() => setQuery("")}>Show all</button>}
      </div>
      <div id="party-questions" className="mt-8 grid gap-5 md:grid-cols-2">
        {filtered.map(({ category, items }) => (
          <section key={category} className="rounded-3xl border border-ink/10 bg-surface px-6 py-4 sm:px-8 sm:py-6">
            <h2 className="mb-2 font-serif text-2xl font-bold text-ink">{category}</h2>
            <ul className="divide-y divide-ink/10">
              {items.map(({ title, slug }) => (
                <li key={slug}>
                  <Link href={`/blog/${slug}`} className="group flex items-center justify-between gap-4 py-3.5 font-semibold leading-snug hover:text-flame-700">
                    {title}
                    <ArrowUpRight size={18} className="shrink-0 text-flame-700 group-hover:translate-x-0.5" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </section>
  )
}
