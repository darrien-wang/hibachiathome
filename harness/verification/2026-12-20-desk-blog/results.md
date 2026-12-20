# Short guest guides

Verified locally on 2026-12-20 PT against 8280f248. No credentials, deployment, customer actions or live API calls were needed.

## Coverage

- The existing chef copy checks passed before editing. All 861 tests passed after editing, including six guide tests for routing, related links, images, pricing, search and sitemap coverage.
- Next production build completed with 172 static pages. The sitemap contains the blog index and all thirteen guide URLs exactly once. The generated HTML for each primary link target exists, including the FAQ booking fragment.
- Chromium loaded only local build artifacts. With scripts disabled the index linked to all twenty articles. All thirteen guide pages contained the full answer, one H1, a unique canonical, the expected BlogPosting headline and URL, the action link and a related article. No noindex directive was present.
- Verified the index and all guides at 320, 390 and 1440 CSS pixels. All 42 views fit the viewport horizontally. Each lead starts on the first screen.
- At 390 pixels with scripts enabled, tested the lobster and twelve-seat questions, rain, vegan, an empty result and the reset action. A regression test guards against matching the end of “vegetables” or part of a number.
- Copy review found no hard violations. The 24 advisory matches are outside this change. The separate TypeScript check still reports the same 85 diagnostics on the base and the candidate, with no new nonblank diagnostics.

## Limits

The build used public defaults and local assets with external requests blocked. Prices are examples under current published rules. Recheck them and the publication date before shipping. Search engine indexing, AI references and attributable new bookings can only be measured after publication.
