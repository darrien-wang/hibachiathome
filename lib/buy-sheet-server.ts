import { createServerSupabaseClient } from "@/lib/supabase"
import { orderPrep, type InvoiceLite } from "@/lib/prep-bom"
import { coolerWork, type CoolerParty } from "@/lib/cooler-sheet"
import { isOutsourced } from "@/lib/outsourced"
import type { SetupSelection } from "@/config/table-themes"

// 后勤采购页（/tools/buy，老板 2026-12-24「有没有一个专门的页面，给后勤人员采购看 他能够随时请求更新」）。
// 连续几天一共要用的全部东西，和工作台「全量单」同一套：用料取 orderPrep（/api/admin/prep 也是它），
// 合计和单位由 lib/full-stock-sheet.ts 出。没定菜单的单不算蛋白，外包的单不算，取消的单不算——
// 三条都跟 /api/admin/prep 一样，改那边的口径要一起改这里。
// 只给数量：不带客人名字、地址、电话、订单号。

type Supa = NonNullable<ReturnType<typeof createServerSupabaseClient>>
type Row = {
  event_start: string | null
  guest_adult_count: number | null
  guest_child_count: number | null
  order_status: string | null
  created_at: string
  invoice_data: InvoiceLite | null
  setup_selection: SetupSelection | null
  dispatch_plan?: unknown
}

export type BuyDay = { date: string; parties: CoolerParty[] }

const YMD = /^\d{4}-\d{2}-\d{2}$/
export const BUY_MAX_DAYS = 7

/** 从 from 起连续 days 天（PT 日，event_start 存的是墙上时间，直接比日期位）。 */
export async function buyDays(supabase: Supa, from: string, days: number): Promise<BuyDay[]> {
  if (!YMD.test(from)) throw new Error("bad date")
  const n = Math.min(BUY_MAX_DAYS, Math.max(1, Math.floor(days) || 1))
  const lo = new Date(`${from}T00:00:00Z`)
  const dates = Array.from({ length: n }, (_, i) => new Date(lo.getTime() + i * 86400_000).toISOString().slice(0, 10))
  const { data, error } = await supabase
    .from("orders")
    .select("event_start, guest_adult_count, guest_child_count, order_status, created_at, invoice_data, setup_selection, dispatch_plan")
    .gte("event_start", new Date(lo.getTime() - 86400_000).toISOString())
    .lt("event_start", new Date(lo.getTime() + (n + 1) * 86400_000).toISOString())
    .order("event_start")
  if (error) throw new Error(error.message)
  const rows = ((data ?? []) as Row[]).filter((r) => r.event_start && !/cancel|void|refund/i.test(r.order_status ?? "") && !isOutsourced(r))
  return dates.map((date) => ({
    date,
    parties: rows
      .filter((r) => (r.event_start as string).slice(0, 10) === date)
      .map((r) => {
        const prep = orderPrep(r.invoice_data, r.created_at, r.guest_adult_count ?? 0, r.guest_child_count ?? 0, r.setup_selection)
        const items = prep.menuKnown ? prep.items : prep.items.filter((i) => i.group !== "protein")
        return { time: "", chef: null, adults: prep.adults, kids: prep.kids, menuKnown: prep.menuKnown, work: coolerWork(prep.items, prep.menuKnown), items }
      }),
  }))
}
