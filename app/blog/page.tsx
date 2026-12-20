import Link from "next/link"
import Image from "next/image"
import { blogPosts } from "@/config/blog-posts"
import { guestGuides, guideTopics } from "@/config/guest-guides"
import GuestQuestions from "./guest-questions"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card"

export const metadata = {
  title: "Hibachi at Home Questions & Party Guides",
  description: "Get quick answers about Real Hibachi pricing, kids’ portions, protein upgrades, rentals, guest counts and what to expect on party day in Southern California.",
  alternates: { canonical: "https://www.realhibachi.com/blog" },
}

const topics = guideTopics.map(category => ({
  category,
  items: guestGuides.filter(guide => guide.category === category).map(({ title, slug, excerpt, sections }) => ({
    title, slug,
    terms: [title, slug, excerpt, ...sections.flatMap(s => [s.heading, s.text])].join(" "),
  })),
}))

export default function BlogPage() {
  return (
    <div className="blog-page-safe mx-auto max-w-6xl px-4 pb-20 text-ink sm:px-8">
      <header className="pt-5 text-center">
        <p className="text-xs font-bold uppercase tracking-[0.14em] text-flame-700">Real Hibachi · Southern California</p>
        <h1 className="mt-3 font-serif text-4xl font-extrabold tracking-tight sm:text-5xl">Planning a hibachi party?</h1>
        <p className="mt-3 text-lg text-clay-700">Quick answers about the food, the cost and getting ready for your chef.</p>
      </header>
      <GuestQuestions topics={topics} />

      <h2 className="mb-6 mt-16 font-serif text-3xl font-extrabold">More guides and chef stories</h2>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
        {blogPosts.map((post) => (
          <Link key={post.id} href={`/blog/${post.slug}`} className="group">
            <Card className="h-full overflow-hidden hover:shadow-lg transition-shadow duration-300">
              <div className="aspect-video relative overflow-hidden">
                <Image
                  src={post.coverImage || "/placeholder.svg"}
                  alt={post.title}
                  fill
                  className="object-cover group-hover:scale-105 transition-transform duration-300"
                />
              </div>
              <CardHeader className="p-4">
                <div className="flex items-center gap-2 text-sm text-gray-500 mb-2">
                  <span>{post.category}</span>
                  <span>•</span>
                  <span>{post.readTime} min read</span>
                </div>
                <h2 className="text-xl font-bold line-clamp-2 group-hover:text-primary transition-colors">
                  {post.title}
                </h2>
              </CardHeader>
              <CardContent className="p-4 pt-0">
                <p className="text-gray-600 line-clamp-3">{post.excerpt}</p>
              </CardContent>
              <CardFooter className="p-4 pt-0 flex items-center gap-3">
                <div className="relative w-8 h-8 rounded-full overflow-hidden">
                  <Image
                    src={post.author.avatar || "/placeholder.svg"}
                    alt={post.author.name}
                    fill
                    className="object-cover"
                  />
                </div>
                <div className="flex flex-col">
                  <span className="text-sm font-medium">{post.author.name}</span>
                  <span className="text-xs text-gray-500">{post.date}</span>
                </div>
              </CardFooter>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  )
}
