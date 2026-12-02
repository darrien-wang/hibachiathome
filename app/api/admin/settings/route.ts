import { type NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { resolveAdminActor, publicActor } from "@/lib/admin-auth"
import { invalidateWorkbenchSettings, loadWorkbenchSettings } from "@/lib/workbench-settings"
import { DEFAULT_SETTINGS, isSettingsSection, sanitizeSection } from "@/lib/workbench-settings-shared"
import {
  CARD_SURCHARGE_RATE,
  DEFAULT_SALES_TAX_RATE,
  FREE_CHANGE_HOURS,
  FULL_SETUP_PER_GUEST,
  GUESTS_PER_CHEF,
  GUEST_TIERS,
  LATE_CANCEL_FEE,
  LOCK_DEPOSIT,
  LOCK_DEPOSIT_FROM,
  LOCK_LATE_CANCEL_FEE,
  MINIMUM_SPEND,
  CLOSED_PARTY_LADDER,
  PARTY_LADDER_CLOSED_AT,
  PRICING_RULES_VERSION,
  PRICING_TERMS_V2_FROM,
  CARD_PROCESSING_RATE,
  ZELLE_VENMO_RATE,
  TABLES_CHAIRS_PER_GUEST,
  TRAVEL_FREE_RADIUS_MILES,
  TRAVEL_RATE_PER_MILE,
  UTENSILS_PER_GUEST,
  WEEKDAY_SPECIAL,
  WEEKDAY_SPECIAL_BLACKOUTS,
} from "@/config/pricing-rules"
import { HOME_BASE_ZIP } from "@/config/home-base"

export const dynamic = "force-dynamic"

// 基础设置 · GET everyone on the team, PUT owner only.
//   GET               -> { ok, settings, defaults, meta, code, viewer }
//   PUT {section, value}      -> validate, upsert one section, return merged
//   PUT {section, reset:true} -> delete the row (back to the code default)
// `code` is the read-only part of the settings screen: numbers that live in
// config/*.ts on purpose (the invoice app mirrors them), shown so the owner
// sees the whole picture in one place.

function codeConfig() {
  return {
    pricing_version: PRICING_RULES_VERSION,
    adult: GUEST_TIERS.adult.price,
    adult_weekday: GUEST_TIERS.adult.weekdayPrice,
    child: GUEST_TIERS.child.price,
    child_weekday: GUEST_TIERS.child.weekdayPrice,
    minimum_spend: MINIMUM_SPEND,
    // Owner 2026-12-01: the lock charges a $9.90 deposit from deposit_from on (it comes off the total, is kept
    // on a cancellation, and inside free_change_hours lock_late_cancel_fee comes on top). Card-on-file bookings
    // from before (D-1006-04, $0) keep their terms: free to cancel up to free_change_hours, late_cancel_fee inside.
    deposit: LOCK_DEPOSIT,
    deposit_from: LOCK_DEPOSIT_FROM,
    free_change_hours: FREE_CHANGE_HOURS,
    lock_late_cancel_fee: LOCK_LATE_CANCEL_FEE,
    late_cancel_fee: LATE_CANCEL_FEE,
    // v1 terms only (orders created before pricing_terms_v2_from): the 4% on card.
    card_surcharge_rate: CARD_SURCHARGE_RATE,
    card_surcharge_scope: "v1_tax_included",
    // v2 "by method" (D-1006-05/06, two bills): cash = listed price (tax in);
    // card = listed + sales tax at the party address + a flat 3% card processing. The default rate is only
    // what an invoice shows before the address is rated, flagged as an estimate.
    pricing_terms_v2_from: PRICING_TERMS_V2_FROM,
    card_processing_rate: CARD_PROCESSING_RATE,
    // Zelle / Venmo paid to the chef directly = listed x (1 + rate); a one-line mention (D-1006-07).
    zelle_venmo_rate: ZELLE_VENMO_RATE,
    default_sales_tax_rate: DEFAULT_SALES_TAX_RATE,
    travel_free_miles: TRAVEL_FREE_RADIUS_MILES,
    travel_rate_per_mile: TRAVEL_RATE_PER_MILE,
    home_base_zip: HOME_BASE_ZIP,
    tables_chairs_per_guest: TABLES_CHAIRS_PER_GUEST,
    utensils_per_guest: UTENSILS_PER_GUEST,
    full_setup_per_guest: FULL_SETUP_PER_GUEST,
    guests_per_chef: GUESTS_PER_CHEF,
    weekday_special_days: WEEKDAY_SPECIAL.eligibleWeekdays,
    weekday_platter_value: WEEKDAY_SPECIAL.appetizerPlatter.value,
    // D-1105-01: closed to new business; orders and leads from before keep it.
    party_size_tiers: CLOSED_PARTY_LADDER,
    party_size_closed_at: PARTY_LADDER_CLOSED_AT,
    blackouts: WEEKDAY_SPECIAL_BLACKOUTS,
  }
}

export async function GET(request: NextRequest) {
  const actor = await resolveAdminActor(request)
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  const { settings, meta } = await loadWorkbenchSettings()
  return NextResponse.json({ ok: true, settings, defaults: DEFAULT_SETTINGS, meta, code: codeConfig(), viewer: publicActor(actor) })
}

export async function PUT(request: NextRequest) {
  const actor = await resolveAdminActor(request)
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  if (actor.role !== "owner") return NextResponse.json({ error: "只有老板能改设置" }, { status: 403 })

  let body: { section?: unknown; value?: unknown; reset?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 })
  }
  if (!isSettingsSection(body.section)) return NextResponse.json({ error: "unknown section" }, { status: 400 })

  const supabase = createServerSupabaseClient()
  if (!supabase) return NextResponse.json({ error: "supabase not configured" }, { status: 500 })

  if (body.reset === true) {
    const { error } = await supabase.from("workbench_settings").delete().eq("key", body.section)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  } else {
    const value = sanitizeSection(body.section, body.value)
    const { error } = await supabase
      .from("workbench_settings")
      .upsert({ key: body.section, value, updated_at: new Date().toISOString(), updated_by: actor.alias }, { onConflict: "key" })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  }
  invalidateWorkbenchSettings()
  const { settings, meta } = await loadWorkbenchSettings()
  return NextResponse.json({ ok: true, settings, meta })
}
