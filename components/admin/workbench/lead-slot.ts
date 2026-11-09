// ============================================================
// Workbench · what ?lead=<id> shows
// ============================================================
// The list holds the newest 300 leads, but a link can name an older one (an
// SMS alert, a notification, an order, a search hit). Then the workbench
// fetches that lead by id (GET /api/admin/leads?id=) instead of saying it
// does not exist. 2026-11-08: a customer's complaint had 305 newer leads and the
// owner's app could only say 找不到这条线索 while he was handling it.

import type { LeadRow } from "./helpers"

/** The last by-id fetch: the id asked for and the lead that came back (a merged lead answers with the one it went into). */
export type FetchedLead = { asked: string; lead: LeadRow | null; failed?: boolean }

export type LeadSlot =
  | { kind: "none" }
  | { kind: "dialog"; lead: LeadRow }
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "failed" }

function answers(fetched: FetchedLead | null, id: string): boolean {
  return !!fetched && (fetched.asked === id || fetched.lead?.id === id)
}

/** Fetch by id when the list has loaded without the lead and no fetch has answered for it yet. */
export function wantsLeadFetch(leadId: string | null, listed: LeadRow | null, fetched: FetchedLead | null, loaded: boolean): boolean {
  return !!leadId && loaded && !listed && !answers(fetched, leadId)
}

export function leadSlot(leadId: string | null, listed: LeadRow | null, fetched: FetchedLead | null, loaded: boolean): LeadSlot {
  if (!leadId) return { kind: "none" }
  if (listed) return { kind: "dialog", lead: listed }
  if (fetched?.lead && fetched.lead.id === leadId) return { kind: "dialog", lead: fetched.lead }
  // Until the list is in, a lead that is on it would flash "not found".
  if (!loaded) return { kind: "none" }
  if (fetched && fetched.asked === leadId) {
    if (fetched.failed) return { kind: "failed" }
    // A merged lead came back under the id it went into; the URL is about to follow it.
    return fetched.lead ? { kind: "loading" } : { kind: "missing" }
  }
  return { kind: "loading" }
}
