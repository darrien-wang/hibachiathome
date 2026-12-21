# QUOTE-01 · 2026-12-21 PT

The isolated candidate is based on 6977b2e9. When distance is unknown, the quote can omit travel even at a zero fee. The previous balance text still called this the whole bill. Pending estimates now explain the omission near both the estimate and the balance. The deposit amount, cash and card amounts, lock lookup, signed totals, checkout submission and webhook code are unchanged.

## Evidence

- Two widths, ten direct cases plus eleven status checks per width on each build. The first ten cover the link with and without a reference, guest count changes and other sources. The rest cover updated quotes, a stale result, a failed lookup and successive page restores. The active warning follows the latest explicit flag even at an unchanged total.
- Both builds passed 12 synthetic quote requests and 28 status checks each. A preliminary version lost the warning when the city table overrode the input. Only a formal quote now persists the computed flag. Locked or email-only checks still return no quote.
- Eight synthetic parties per build tested both the direct and receipt link using a local component with a stub link. Failure, measured zero, a positive estimate and a late zero were checked at both widths. A late zero clears the flag without changing the total. No real link opened. No notifications, checkout or charges.
- Production build of this four-file change alone completed 172 pages with external network disabled. It skipped lint and type validation. Strict entry checks using the local dependency snapshot retained the same diagnostics before and after. Exact native patch 521c12322f28 applied and reversed against the pinned export.

The offline runners and their pinned inputs are kept under the project’s private collaboration directory. From its root, run the three QUOTE-01-订金页保留路费待核 scripts using Node. The service test checks both versions. The two browser tests default to the original and use --patched for this revision. The private report records hashes and test paths. A legacy quote with neither a stored status nor a link flag cannot establish the earlier travel promise. Verification concerns the estimate display only.
