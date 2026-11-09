// Where a lead lives now. Merging folds duplicates into the oldest row and
// leaves merged_into on the ones folded away (PATCH /api/admin/leads, action
// "merge"); their timeline moves with them. An old link - an SMS alert, a
// notification, an order - can still name a folded-away id, so the workbench
// walks merged_into to the lead that holds the conversation now.
//
// Pure: the caller passes the lookup, so the walk is unit-tested without a
// database (tests/lead-by-id.test.ts).

/**
 * Follows merged_into from `id` to the end of the chain, `maxHops` at most,
 * and stops on a loop instead of spinning. `mergedInto` answers null for a
 * lead that was not merged, does not exist, or could not be read.
 */
export async function followMerges(
  id: string,
  mergedInto: (id: string) => Promise<string | null>,
  maxHops = 5,
): Promise<string> {
  const seen = new Set([id])
  let current = id
  for (let hop = 0; hop < maxHops; hop++) {
    const next = await mergedInto(current)
    if (!next || seen.has(next)) return current
    seen.add(next)
    current = next
  }
  return current
}
