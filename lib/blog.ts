import { blogPosts as stories } from "@/config/blog-posts"
import { guestGuides, type GuestGuide } from "@/config/guest-guides"
import type { BlogPost } from "@/types/blog"

type Article = BlogPost | GuestGuide
const blogPosts: Article[] = [...guestGuides, ...stories]

export function getBlogPosts(): Article[] {
  return blogPosts
}

export function getBlogPost(slug: string): Article | undefined {
  return blogPosts.find((post) => post.slug === slug)
}

export function getRelatedPosts(currentSlug: string, limit = 3): Article[] {
  return blogPosts.filter((post) => post.slug !== currentSlug).slice(0, limit)
}

export function getBlogPostsByCategory(category: string): Article[] {
  return blogPosts.filter((post) => post.category === category)
}

export function getAllCategories(): string[] {
  const categories = blogPosts.map((post) => post.category)
  return [...new Set(categories)]
}
