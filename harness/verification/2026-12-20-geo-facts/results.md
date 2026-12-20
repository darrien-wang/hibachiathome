# Public facts and FAQ checks, 2026-12-20

Local candidate on 8280f248. The two chef-copy smoke tests passed before edits. No payment, message, quote submission, customer URL or production API call was used to test this feature.

- Node with the cached tsx runner passed all 859 tests including the four new public facts tests. The holiday scenarios for 15 adults before travel, add-ons and gratuity gave $898.50 on December 24 and 31, and $823.50 on January 4.
- An early draft failed the public deposit copy check. The final FAQ links the two existing booking choices to the wording on the quote page. The copy check then reported zero hard failures and the same 24 advisory findings as the baseline.
- Built the final files with Next.js 15.2.8 without production secrets and with outbound connections blocked. All 159 static pages were generated. This build skips type checks and lint. Separate tsc reported the same 85 existing diagnostics as the chef release, identical after blank lines were removed. None were in changed files.
- Matched the 50 links in the generated long text to the 50 public city pages and the sitemap. Verified 50 unique anchors on the rendered AI page, including Santa Barbara. Checked the generated FAQ HTML and structured booking, host, headcount and holiday answers. Counts were 21 English, 17 Spanish and six private chef entries.
- Checked the homepage, mobile hibachi, private chef, both FAQ pages, Spanish landing, AI, catering, on-site grill, Palm Springs city and quote HTML in local headless Chromium at 320, 390 and 1440 px. No horizontal overflow across 33 checks. Browser requests were intercepted and served local HTML, CSS and fonts with client scripts disabled. No claim about indexing, recommendation lift or orders.
- At release, recheck actual last modification dates for changed routes, both cached text files, the AI page, public API description and the underlying HTML and JSON-LD. Retain the existing 50-city observation window.
