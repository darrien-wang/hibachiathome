import { type NextRequest, NextResponse } from "next/server"
import { createServerSupabaseClient } from "@/lib/supabase"
import { stockWho } from "@/lib/stocktake-server"
import { buyDays, BUY_MAX_DAYS } from "@/lib/buy-sheet-server"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

// 后勤采购页（/tools/buy，老板 2026-12-24，lib/buy-sheet-server.ts）。
//   GET ?t=<token>&from=YYYY-MM-DD&days=N   从 from 起连续 N 天（最多 7 天）每天的场次用料，只有数量。
// 链接和盘点页是同一条 token（staff_members.stock_token）：工作台「仓库 → 盘点」发的、收的就是它。
// 工作台登录的人不带 t 也能看。只读。

const noStore = { "cache-control": "no-store" } as const
const PT = "America/Los_Angeles"

export async function GET(request: NextRequest) {
  const supabase = createServerSupabaseClient()
  if (!supabase) return NextResponse.json({ ok: false, error: "supabase not configured" }, { status: 500, headers: noStore })
  const me = await stockWho(request, supabase)
  if (!me) return NextResponse.json({ ok: false, error: "链接不对或者已经收回了，找老板要一条新的" }, { status: 401, headers: noStore })
  const sp = request.nextUrl.searchParams
  const qf = sp.get("from") ?? ""
  const from = /^\d{4}-\d{2}-\d{2}$/.test(qf) ? qf : new Date().toLocaleDateString("en-CA", { timeZone: PT })
  const days = Math.min(BUY_MAX_DAYS, Math.max(1, Number(sp.get("days")) || 2))
  try {
    const list = await buyDays(supabase, from, days)
    return NextResponse.json({ ok: true, me: { name: me.name }, asOf: new Date().toISOString(), from, days: list }, { headers: noStore })
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500, headers: noStore })
  }
}
