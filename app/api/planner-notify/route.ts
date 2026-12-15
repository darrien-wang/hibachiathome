import { type NextRequest, NextResponse } from "next/server"
import { leadOnNumber } from "@/lib/merged-leads"
import { liveConversation, liveReasonZh } from "@/lib/live-conversation"
import { sendSms, toE164 } from "@/lib/sms-thread"
import { getSupabaseAdmin } from "@/lib/supabase-admin"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// The party planner's own texts (决策日志 D-0917-01): four milestones to a host
// ("your first guest joined", "half are in", "everyone picked", "3 days out and
// some haven't") and one reminder to any friend who asked for it.
//
// Server-to-server only, same shared admin token as /api/planner-unlock. The
// planner app decides WHETHER to text - who the verified host is, which
// milestone, the once-only stamps, the per-number daily cap - and writes the
// words. This route only sends, through the threaded sender, so the text comes
// from the business line and sits in the workbench conversation when the
// person replies to it.
// find_party: someone asked the planner's front door to send them the private
// link to their own party (决策日志 D-0917-02).
const KINDS = new Set(["host_first", "host_half", "host_all", "host_nudge", "guest_reminder", "find_party"])

// Held while the person is in a live conversation with us (lib/live-conversation.ts,
// owner 2026-12-14): Andrew got "everyone has picked - your party menu is
// complete... send it to us" six minutes after the desk had texted him the final
// total. The milestone is filed on the lead for the desk instead, and the
// planner is told it was delivered, so it neither emails the same news nor tries
// again tomorrow. When the note cannot be filed (no lead on the number, the
// database unreachable) the text goes out as before: held must mean someone
// will see it. find_party is never held: the person just asked for that link.
const HOLD_WHEN_LIVE = new Set(["host_first", "host_half", "host_all", "host_nudge", "guest_reminder"])

const KIND_ZH: Record<string, string> = {
  host_first: "第一位客人加入",
  host_half: "一半客人已加入",
  host_all: "所有人都点好了（请主人确认菜单）",
  host_nudge: "派对前 3 天还有人没点",
  guest_reminder: "提醒客人的朋友点菜",
}

/** The held text on the lead's timeline, where the desk card shows it ([SOP:auto_held]). False when it could not be filed. */
async function fileHeld(phone: string, kind: string, text: string, why: string): Promise<boolean> {
  const supabase = getSupabaseAdmin()
  if (!supabase) return false
  const lead = await leadOnNumber(supabase, phone.replace(/\D/g, "").slice(-10), "id").catch(() => null)
  if (!lead) return false
  const { error } = await supabase.from("lead_touchpoints").insert({
    lead_id: lead.leadId,
    touchpoint_type: "agent_note",
    touchpoint_source: "planner_notify",
    external_touchpoint_id: null,
    raw_payload_json: {
      note: `[SOP:auto_held] 派对页自动短信没发（${why}）：${KIND_ZH[kind] ?? kind}。要紧的话在对话里说一次，不要原样转发：${text}`.slice(0, 1900),
      kind,
      held: "in_conversation",
    },
    occurred_at: new Date().toISOString(),
  })
  if (error) console.error("[planner-notify] held note insert failed", { kind, error: error.message })
  return !error
}

export async function POST(request: NextRequest) {
  const expected = process.env.INVOICE_UPDATE_ADMIN_TOKEN?.trim()
  const provided = request.headers.get("x-admin-token")?.trim()
  if (!expected || !provided || provided !== expected) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 })
  }

  let body: { phone?: string; body?: string; kind?: string }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 })
  }

  const phone = toE164(String(body.phone ?? "").trim())
  const text = String(body.body ?? "").trim()
  const kind = String(body.kind ?? "")
  if (!phone) return NextResponse.json({ ok: false, error: "phone_invalid" }, { status: 400 })
  if (!KINDS.has(kind)) return NextResponse.json({ ok: false, error: "kind_invalid" }, { status: 400 })
  if (text.length < 10 || text.length > 600) return NextResponse.json({ ok: false, error: "body_invalid" }, { status: 400 })
  // every planner text is ours and says so; refuse anything that does not
  if (!text.startsWith("Real Hibachi:")) return NextResponse.json({ ok: false, error: "body_unsigned" }, { status: 400 })

  if (HOLD_WHEN_LIVE.has(kind)) {
    const live = await liveConversation(phone)
    if (live.live && (await fileHeld(phone, kind, text, liveReasonZh(live)))) {
      return NextResponse.json({ ok: true, delivered: true, held: "in_conversation", reason: live.reason })
    }
  }

  const sms = await sendSms(phone, text)
  if (!sms.ok) console.error("[planner-notify] sms failed", { kind, error: sms.error })
  return NextResponse.json({ ok: true, delivered: sms.ok, error: sms.ok ? undefined : sms.error })
}
