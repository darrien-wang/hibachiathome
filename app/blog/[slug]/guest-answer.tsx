import Link from "next/link"
import { ArrowLeft, ArrowRight } from "lucide-react"
import { BUSINESS_ID, JsonLd } from "@/components/structured-data"
import { getBlogPost } from "@/lib/blog"
import type { GuestGuide } from "@/config/guest-guides"

const origin = "https://www.realhibachi.com"

export default function GuestAnswer({ guide }: { guide: GuestGuide }) {
  const related = getBlogPost(guide.related)
  const url = `${origin}/blog/${guide.slug}`
  const article = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: guide.title,
    description: guide.excerpt,
    image: origin + guide.coverImage,
    datePublished: new Date(guide.date).toISOString(),
    author: { "@type": "Organization", name: "Real Hibachi", url: origin },
    publisher: { "@id": BUSINESS_ID },
    mainEntityOfPage: url,
    articleSection: guide.category,
    inLanguage: "en-US",
  }
  const date = new Date(guide.date).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  })

  return (
    <div className="bg-surface text-ink">
      <JsonLd data={article} />
      <div className="blog-page-safe mx-auto max-w-3xl px-5 pb-24 md:px-10">
        <Link href="/blog" className="inline-flex items-center gap-2 py-2 text-sm font-bold text-flame-700 hover:underline">
          <ArrowLeft size={16} aria-hidden /> All party questions
        </Link>
        <article className="mt-6">
          <p className="text-xs font-bold uppercase tracking-[0.14em] text-flame-700">{guide.category}</p>
          <h1 className="mt-3 font-serif text-4xl font-extrabold leading-[1.06] tracking-tight sm:text-5xl">
            {guide.title}
          </h1>
          <p className="mt-5 text-lg font-medium leading-relaxed sm:text-xl sm:leading-relaxed">{guide.excerpt}</p>
          <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-ink/15 pb-6 text-sm text-clay-700">
            <span className="font-bold">Real Hibachi</span>
            <span aria-hidden>·</span>
            <time dateTime={guide.date}>{date}</time>
          </div>
          {guide.sections.map(({ heading, text }) => (
            <section key={heading} className="mt-7">
              <h2 className="font-serif text-2xl font-bold leading-tight">{heading}</h2>
              <p className="mt-2 text-[17px] leading-7 text-clay-700">{text}</p>
            </section>
          ))}
          <Link href={guide.next.href} className="mt-8 inline-flex min-h-12 items-center gap-3 rounded-full bg-flame-700 px-6 py-3 font-bold text-white hover:bg-ink">
            {guide.next.label} <ArrowRight size={18} aria-hidden />
          </Link>
        </article>
        {related && (
          <nav aria-label="Related article" className="mt-10 border-t border-ink/15 pt-6">
            <p className="text-xs font-bold uppercase tracking-[0.12em] text-clay-700">You might also ask</p>
            <Link href={`/blog/${related.slug}`} className="mt-2 flex items-center justify-between gap-6 text-lg font-bold text-flame-700 hover:underline">
              {related.title}<ArrowRight size={19} className="shrink-0" aria-hidden />
            </Link>
          </nav>
        )}
      </div>
    </div>
  )
}
