import { type NextRequest, NextResponse } from "next/server"
import { resolveAdminActor } from "@/lib/admin-auth"
import { createServerSupabaseClient } from "@/lib/supabase"
import { HOME_BASE_QUERY } from "@/config/home-base"
import { decodePlusCode, parseLatLng, parsePlusCode, recoverPlusCode } from "@/lib/plus-code"
import { actualPlan, planTiers, TABLES_EXTRA_MINUTES, type DispatchParams, type TierPlan } from "@/lib/dispatch"
import { orderPrep, type InvoiceLite } from "@/lib/prep-bom"
import type { SetupSelection } from "@/config/table-themes"
import { makeResolver, streetless, type Located } from "@/lib/address-resolve"
import { emptyMatrix, googleMatrix, osrmMatrix, ptInstantMs, type Matrix } from "@/lib/drive-matrix"
import { geocode } from "@/lib/travel-distance"
import { getWorkbenchSettings } from "@/lib/workbench-settings"
import { orderPaidHeads, planForOrder } from "@/lib/dispatch-plan-order"
import { sheetStates, staleHolders, teamNeedingSheet, type SheetLink } from "@/lib/chef-notify"
import { wallToInstant } from "@/lib/first-response"
import { outsourcedMark, partnerInvoiceUrl, splitOutsourced } from "@/lib/outsourced"
import { shareFractions } from "@/lib/guest-share"
import { apprenticesOf, type Apprentice } from "@/lib/apprentices"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

// 一天几场摆到地图上，并算出最少要几个师傅、谁接谁（老板 2026-09-29）。
// 判断规则和它为什么这么写，见 lib/dispatch.ts。地址怎么查见 lib/address-resolve.ts，
// 车程怎么算见 lib/drive-matrix.ts——这两块和分享出去的排班页（/tools/schedule）共用。
//
// 这里多的一层是缓存：坐标查过就存进 address_geo——Nominatim 每秒只准问一次，Google
// 按次计费，而地址不会自己搬家。分享页不走这一层，它什么都不存。
//
// 车程在 设置 → 派工 的开关打开时走 Google（按师傅出发时刻预测路况），否则 OSRM。
// Google 任何一步失败都整体退回 OSRM，不把两个来源的数字混在一张图里。

type OrderRow = {
  id: string
  order_no: string
  customer_name: string | null
  customer_phone: string | null
  event_start: string | null
  event_address: string | null
  guest_adult_count: number | null
  guest_child_count: number | null
  order_status: string | null
  created_at?: string | null
  invoice_data?: InvoiceLite | null
  setup_selection?: SetupSelection | null
  dispatch_plan?: unknown
  difficulty_score?: number | null
  difficulty_note?: string | null
  difficulty_source?: string | null
  requested_staff_member_id?: string | null
  tables_pickup_later?: boolean | null
}

/** 派工一行：帮手是 assistant_chef；guest_share / pay_fixed_cents 用来算按人头比拆的场。 */
type AsgRow = { order_id: string; staff_member_id: string; assignment_role: string | null; guest_share: number | null; pay_fixed_cents: number | null }
type DriveSource = "google_traffic" | "google" | "osrm" | "none"

const norm = (a: string) => a.trim().replace(/\s+/g, " ").toLowerCase()

const safeGeocode = async (q: string) => {
  try {
    return await geocode(q)
  } catch {
    return null
  }
}

/**
 * 带缓存的地址解析。精确的、手工钉的、Google 已经试过的，都直接用缓存；剩下的是
 * "只到城市"或"查不到"而且 Google 还没试过——接上 Google 之前存的那批，值得再给一次
 * 机会，否则它们会永远停在市中心。
 */
async function locate(
  supabase: ReturnType<typeof createServerSupabaseClient>,
  resolver: ReturnType<typeof makeResolver>,
  address: string,
): Promise<Located | null> {
  const key = norm(address)
  if (!key) return null
  const gkey = process.env.GOOGLE_MAPS_API_KEY ?? ""
  if (supabase) {
    const { data } = await supabase.from("address_geo").select("lat, lng, label, found").eq("query", key).maybeSingle()
    if (data) {
      const row = data as { lat: number | null; lng: number | null; label: string | null; found: boolean }
      const label = row.label ?? ""
      const precise = row.found && row.lat !== null && row.lng !== null && !label.startsWith("~")
      const settled = precise || label.includes("手工定位") || label.includes("google:") || !gkey
      if (settled) {
        return row.found && row.lat !== null && row.lng !== null
          ? { lat: row.lat, lng: row.lng, label: row.label ?? address, approx: label.startsWith("~") }
          : null
      }
    }
  }

  const hit = await resolver.resolve(address)

  if (supabase) {
    await supabase
      .from("address_geo")
      .upsert({
        query: key,
        lat: hit?.lat ?? null,
        lng: hit?.lng ?? null,
        // Google 试过但没帮上忙的也要记下来（"google:miss"），不然下次打开还会再问一遍。
        label: hit ? (gkey && !hit.label.includes("google:") ? `${hit.label} · google:miss` : hit.label) : gkey ? "google:miss" : null,
        found: !!hit,
        geocoded_at: new Date().toISOString(),
      })
      .select("query")
  }
  return hit
}

// 同一天的图来回开（每次「定位」都会重载），别每次都去问一遍路——尤其是按次计费的那家。
const driveCache = new Map<string, { at: number; matrix: Matrix; source: DriveSource; note: string | null }>()
const DRIVE_TTL_MS = 15 * 60_000

const clock = (minutesOfDay: number) => {
  const h = Math.floor(minutesOfDay / 60) % 24
  const m = minutesOfDay % 60
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`
}

export async function GET(request: NextRequest) {
  const actor = await resolveAdminActor(request)
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  const supabase = createServerSupabaseClient()
  if (!supabase) return NextResponse.json({ error: "not configured" }, { status: 500 })

  const date = (request.nextUrl.searchParams.get("date") ?? "").trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "date required" }, { status: 400 })

  // event_start 存的是墙上时间（按 UTC 写入），所以"哪一天"直接比 ISO 日期位，
  // 不做时区换算——换算会把 12:00 变成前一天。
  const { data } = await supabase
    .from("orders")
    .select("id, order_no, customer_name, customer_phone, event_start, event_address, guest_adult_count, guest_child_count, order_status, created_at, invoice_data, setup_selection, dispatch_plan, difficulty_score, difficulty_note, difficulty_source, requested_staff_member_id, tables_pickup_later")
    .gte("event_start", `${date}T00:00:00`)
    .lt("event_start", `${date}T23:59:59`)
    .order("event_start")

  const rows = ((data ?? []) as OrderRow[]).filter((r) => !/cancel|void|refund/i.test(r.order_status ?? ""))
  // 外包的单（老板 2026-11-18，lib/outsourced.ts）合作公司去做：不定位、不进排班、不算师傅数，
  // 单独列在 outsourced 里。stops / plans / drive 只有直营的单——份额页拖单和 desk dispatch 读的也是这几个。
  // 名单和备料单链接两类都读：外包前拿过备料单的人，"通知改动"还要告诉他不用去。
  const { direct, outsourced } = splitOutsourced(rows)

  type StopRow = {
    id: string
    orderNo: string
    name: string
    phone: string | null
    address: string
    time: string
    startMin: number
    guests: number
    /** 真实人数（大人 + 小孩），按人头分的时候填的就是这个口径（派工 guest_share）。 */
    people: number
    /** 真实的大人 / 小孩数，悬停看。 */
    headsNote: string
    lat: number | null
    lng: number | null
    approx: boolean
    /** 这一场要布置桌椅（发票或 setup 里订了桌椅），而且做完要当场收：和下一台之间多留 30 分。 */
    tables: boolean
    /**
     * 有桌椅，但桌椅先留在客人家，这位师傅当天最后一台做完再回来收（老板 2026-12-09，Carla → Raquel
     * 12/12 隔 3 分钟车程就差收桌椅那 30 分）：排班当它没桌椅，不多留那 30 分。
     */
    tablesLater: boolean
    /** 派工计划：几位师傅几台灶、哪来的（lib/dispatch-plan.ts）。两位以上的单图上要点名。 */
    plan: { chefs: number; grills: number; source: "rule" | "owner" | "promise" }
    /** 难度小结（2026-11-13）：1–5 分 + 理由，内部看。没打分是 null。 */
    difficulty: { score: number; note: string | null; source: string | null } | null
    /** 客人点名要的师傅（订单上的 requested_staff_member_id），拖单换人时提醒。 */
    requestedChefId: string | null
    /** 学徒占位（老板 2026-12-18，lib/apprentices.ts）：师傅自己带的人，只有名字和跟谁，不算人头不拿工钱。 */
    apprentices: Apprentice[]
  }
  const resolver = makeResolver({ googleKey: process.env.GOOGLE_MAPS_API_KEY || null })
  const stops: StopRow[] = []
  for (const r of direct) {
    const addr = (r.event_address ?? "").trim()
    const geo = addr ? await locate(supabase, resolver, addr) : null
    const t = r.event_start ? new Date(r.event_start) : null
    const startMin = t ? t.getUTCHours() * 60 + t.getUTCMinutes() : 0
    // 和备料单同一个判定：算出来要装桌子或椅子的就是有桌椅。
    const hasTables = orderPrep(r.invoice_data ?? null, r.created_at ?? null, r.guest_adult_count ?? 0, r.guest_child_count ?? 0, r.setup_selection ?? null).items.some((i) => i.id === "tables" || i.id === "tables_bare" || i.id === "chairs")
    const later = hasTables && r.tables_pickup_later === true
    stops.push({
      id: r.id,
      orderNo: r.order_no,
      name: (r.customer_name ?? "").trim() || "未留名",
      phone: r.customer_phone ?? null,
      address: addr,
      time: clock(startMin),
      startMin,
      // 折算人数：大人 1、小孩 0.5（老板 2026-11-14），和派几位师傅同一个数。
      guests: orderPaidHeads(r),
      people: (r.guest_adult_count ?? 0) + (r.guest_child_count ?? 0),
      headsNote: `${r.guest_adult_count ?? 0} 大${r.guest_child_count ? ` ${r.guest_child_count} 小` : ""}`,
      lat: geo?.lat ?? null,
      lng: geo?.lng ?? null,
      // 图钉不是门口的两种情况：查不到街道退到了城市，或者地址本来就只写了城市。
      // 手工定位过的不算。
      approx: !!geo && (!!geo.approx || (streetless(addr) && !geo.label.includes("手工定位"))),
      tables: hasTables && !later,
      tablesLater: later,
      plan: (() => {
        const p = planForOrder({ invoice_data: r.invoice_data ?? null, guest_adult_count: r.guest_adult_count, guest_child_count: r.guest_child_count, event_start: r.event_start, dispatch_plan: r.dispatch_plan ?? null })
        return { chefs: p.chefs, grills: p.grills, source: p.source }
      })(),
      difficulty: r.difficulty_score ? { score: r.difficulty_score, note: r.difficulty_note ?? null, source: r.difficulty_source ?? null } : null,
      requestedChefId: r.requested_staff_member_id ?? null,
      apprentices: apprenticesOf(r.dispatch_plan),
    })
  }

  const settings = await getWorkbenchSettings()
  const dp = settings.dispatch
  const params: DispatchParams = {
    busyMinMinutes: dp.busy_min_minutes,
    busyMaxMinutes: dp.busy_max_minutes,
    arriveEarlyMinutes: dp.arrive_early_minutes,
  }

  // 车程只在定位到的场次之间算；定位不到的那几场各占一个师傅。
  const placedIdx = stops.map((s, i) => (s.lat !== null && s.lng !== null ? i : -1)).filter((i) => i >= 0)
  const pts = placedIdx.map((i) => ({ lat: stops[i].lat as number, lng: stops[i].lng as number }))
  const startsPlaced = placedIdx.map((i) => stops[i].startMin)

  let source: DriveSource = "none"
  let note: string | null = null
  let small: Matrix = emptyMatrix(pts.length)

  if (pts.length >= 2) {
    const wantGoogle = settings.dispatch.google_traffic && !!process.env.GOOGLE_MAPS_API_KEY
    const cacheKey = JSON.stringify([date, wantGoogle, pts, startsPlaced, params])
    const cached = driveCache.get(cacheKey)
    if (cached && Date.now() - cached.at < DRIVE_TTL_MS) {
      small = cached.matrix
      source = cached.source
      note = cached.note
    } else {
      if (wantGoogle) {
        // 师傅上路的时刻：开场后 90–120 分钟之间，取中间那个点去问路况。
        const depart = startsPlaced.map((s) => ptInstantMs(date, s + Math.round((params.busyMinMinutes + params.busyMaxMinutes) / 2)))
        const g = await googleMatrix(pts, startsPlaced, depart, process.env.GOOGLE_MAPS_API_KEY as string)
        if ("matrix" in g) {
          small = g.matrix
          source = g.traffic ? "google_traffic" : "google"
        } else {
          note = `Google 拒了：${g.error}。这次用的是不含堵车的车程。`
        }
      } else if (settings.dispatch.google_traffic) {
        note = "开了 Google 路况，但服务器上没配 GOOGLE_MAPS_API_KEY"
      }
      if (source === "none") {
        const o = await osrmMatrix(pts)
        if (o) {
          small = o
          source = "osrm"
        } else {
          note = "车程没算出来（路线服务没响应），下面的排班只能当每场各派一个师傅"
        }
      }
      // 想要 Google 却退回了 OSRM 的这次不缓存：老板去后台把 key 修好之后，
      // 下一次打开就该立刻用上，而不是再看 15 分钟的旧结果。
      const degraded = wantGoogle && source === "osrm"
      if (source !== "none" && !degraded) driveCache.set(cacheKey, { at: Date.now(), matrix: small, source, note })
    }
  }

  // 摊回全部场次的下标：planDay 看的是"当天所有场次"，定位不到的那几行全是 null。
  const n = stops.length
  const minutes = Array.from({ length: n }, () => new Array<number | null>(n).fill(null))
  const miles = Array.from({ length: n }, () => new Array<number | null>(n).fill(null))
  placedIdx.forEach((gi, a) => placedIdx.forEach((gk, b) => {
    minutes[gi][gk] = small.minutes[a]?.[b] ?? null
    miles[gi][gk] = small.miles[a]?.[b] ?? null
  }))

  // 三档容忍度各排一版，再加多派的几版（见 lib/dispatch.ts planTiers）。
  // 两台里有一台要布置桌椅，中间多留 30 分（见 lib/dispatch.ts TABLES_EXTRA_MINUTES）。
  // 要两位以上师傅的单（超过 30 人等，lib/dispatch-plan.ts）占几个人就排几条线（老板 2026-11-13）。
  const plans = planTiers(stops.map((s) => s.startMin), minutes, params, dp.late_ok_minutes, dp.late_limit_minutes, (a, b) => (stops[a].tables || stops[b].tables ? TABLES_EXTRA_MINUTES : 0), stops.map((s) => s.plan.chefs))
  const home = await locate(supabase, resolver, HOME_BASE_QUERY)

  // 指派（老板 2026-09-30）：图上直接给每条线派师傅。这里带上每单现在派给了谁、能派的师傅名单；
  // 写入走 /api/admin/chefs 的 assign，和订单弹窗、厨师页是同一套。
  const ACTIVE = ["tentative", "confirmed", "completed"]
  const [{ data: asg }, { data: sheetLinks }, { data: staff }] = await Promise.all([
    rows.length
      ? supabase.from("order_staff_assignments").select("order_id, staff_member_id, assignment_role, guest_share, pay_fixed_cents").in("order_id", rows.map((r) => r.id)).in("assignment_status", ACTIVE)
      : Promise.resolve({ data: [] as AsgRow[] }),
    rows.length
      ? supabase.from("chef_sheet_links").select("order_id, staff_member_id, sent_via, first_opened_at, last_opened_at, sent_at, revoked_at, stale").in("order_id", rows.map((r) => r.id))
      : Promise.resolve({ data: [] as Array<SheetLink & { order_id: string }> }),
    supabase.from("staff_members").select("id, display_name, full_name, status, is_bookable, role").neq("status", "deleted").order("display_name", { ascending: true }),
  ])
  const chefIdsOf = new Map<string, string[]>()
  // 帮手（学徒跟台，角色 assistant_chef）单独一份：不算这单的师傅，也不拿工钱。
  const helperIdsOf = new Map<string, string[]>()
  for (const a of (asg ?? []) as AsgRow[]) {
    const m = a.assignment_role === "assistant_chef" ? helperIdsOf : chefIdsOf
    m.set(a.order_id, [...(m.get(a.order_id) ?? []), a.staff_member_id])
  }
  // 派工上记了和平分不一样的人头（老板 2026-12-15 Steven / Sisi 26 / 15，lib/guest-share.ts）：
  // 份额页按人头比算这几位各占几成（师傅 id → 0–1）；平分的单没有这一项，页面照旧 ÷ 人数。一口价的人占 0。
  const sharesOf = new Map<string, Record<string, number>>()
  {
    const byOrder = new Map<string, AsgRow[]>()
    for (const a of (asg ?? []) as AsgRow[]) if (a.assignment_role !== "assistant_chef") byOrder.set(a.order_id, [...(byOrder.get(a.order_id) ?? []), a])
    for (const r of rows) {
      const list = byOrder.get(r.id) ?? []
      const sharing = list.filter((a) => a.pay_fixed_cents == null)
      const fr = shareFractions(sharing.map((a) => ({ id: a.staff_member_id, guestShare: a.guest_share })), (r.guest_adult_count ?? 0) + (r.guest_child_count ?? 0))
      if (!fr) continue
      const out: Record<string, number> = Object.fromEntries(list.map((a) => [a.staff_member_id, 0]))
      sharing.forEach((a, i) => (out[a.staff_member_id] = fr[i]))
      sharesOf.set(r.id, out)
    }
  }
  const chefs = ((staff ?? []) as Array<{ id: string; display_name: string | null; full_name: string | null; status: string | null; is_bookable: boolean | null; role?: string | null }>).map((s) => ({
    id: s.id,
    name: (s.display_name ?? s.full_name ?? "").trim() || "未命名",
    active: s.status === "active" && s.is_bookable !== false,
    // 能当帮手的：在职、不是后勤（学徒还没开放派单也可以跟台）
    canHelp: s.status === "active" && s.role !== "logistics",
    // 拖单板按它把这周没单的临时工收起来（lib/share-move boardRows）
    role: s.role ?? "chef",
  }))

  // 排班图上悄悄改的名单还欠谁一个通知（老板 2026-11-13：plan 的时候不发，最后点"通知改动"一起发）。
  // 从备料单链接和现在的名单现算：拿着链接却不在名单上的要说"不用去"；这单发过备料单、新上来还没拿到的要发。
  // 派对开始了就不算了，和 assign 当场通知的规矩一样。
  const linksOf = new Map<string, SheetLink[]>()
  for (const l of (sheetLinks ?? []) as Array<SheetLink & { order_id: string }>) linksOf.set(l.order_id, [...(linksOf.get(l.order_id) ?? []), l])
  const startOf = new Map(rows.map((r) => [r.id, r.event_start ? wallToInstant(r.event_start) : NaN]))
  const pendingOf = (id: string) => {
    const st = startOf.get(id) ?? NaN
    if (Number.isFinite(st) && st <= Date.now()) return { add: [] as string[], remove: [] as string[] }
    const team = [...(chefIdsOf.get(id) ?? []), ...(helperIdsOf.get(id) ?? [])]
    const links = linksOf.get(id) ?? []
    return { add: teamNeedingSheet(team, links), remove: staleHolders(team, links) }
  }
  // 份额页按这个给每格上色：发了 / 看了 / 改了没通知；不在里面 = 没发。派对开始了就不标。
  const sheetOf = (id: string) => {
    const st = startOf.get(id) ?? NaN
    if (Number.isFinite(st) && st <= Date.now()) return undefined
    return sheetStates([...(chefIdsOf.get(id) ?? []), ...(helperIdsOf.get(id) ?? [])], linksOf.get(id) ?? [])
  }

  // 三个方案各存各的人（老板 2026-11-13「这三个tab 数据之间不能串 而且要保存我最终选择的路线」）。
  const { data: dayPlanRow } = await supabase.from("dispatch_day_plans").select("chosen_key, drafts, saved_at, saved_by").eq("day", date).maybeSingle()
  const dayPlan = {
    chosenKey: (dayPlanRow?.chosen_key as string | null) ?? null,
    drafts: ((dayPlanRow?.drafts as Record<string, Record<string, string[]>> | null) ?? {}) as Record<string, Record<string, string[]>>,
    savedAt: (dayPlanRow?.saved_at as string | null) ?? null,
    savedBy: (dayPlanRow?.saved_by as string | null) ?? null,
  }

  // 外包单给了哪家合作公司（老板 2026-11-23，lib/partner-settlement-server.ts）。
  const outIds = outsourced.map((r) => r.id)
  const [{ data: partnerRows }, { data: allocRows }] = await Promise.all([
    supabase.from("partners").select("id, name, active").eq("partner_type", "contractor").order("created_at"),
    outIds.length
      ? supabase.from("order_partner_allocations").select("order_id, partner_id, status").in("order_id", outIds).eq("role", "contractor").neq("status", "voided")
      : Promise.resolve({ data: [] as Array<{ order_id: string; partner_id: string; status: string }> }),
  ])
  const partnerOf = new Map(((allocRows ?? []) as Array<{ order_id: string; partner_id: string; status: string }>).map((a) => [a.order_id, a]))

  // 现在派的那版：每位师傅这天手上的几台一条线（lib/dispatch.ts actualPlan）。只算师傅，不算帮手。
  const actualOut = stops.some((s) => (chefIdsOf.get(s.id) ?? []).length)
    ? actualPlan(stops.map((s) => s.startMin), minutes, params, dp.late_ok_minutes, stops.map((s) => chefIdsOf.get(s.id) ?? []), stops.map((s) => s.plan.chefs), (a, b) => (stops[a].tables || stops[b].tables ? TABLES_EXTRA_MINUTES : 0))
    : null
  const planOut = (plan: TierPlan) => ({
    key: plan.key,
    tolerance: plan.tolerance,
    chefs: plan.chefs,
    spread: plan.spread,
    onePerParty: plan.onePerParty,
    chains: plan.chains.map((c) => c.map((i) => stops[i].id)),
    links: plan.links.map((l) => ({
      fromId: stops[l.from].id,
      toId: stops[l.to].id,
      minutes: l.driveMinutes,
      extra: l.extraMinutes,
      miles: miles[l.from][l.to],
      bestLate: l.bestLate,
      worstLate: l.worstLate,
      grade: l.grade,
      fix: l.fix ? { minutes: l.fix.minutes, laterStart: clock(l.fix.laterStartMin), earlierStart: l.fix.earlierStartMin === null ? null : clock(l.fix.earlierStartMin) } : null,
    })),
  })
  return NextResponse.json({
    ok: true,
    date,
    dayPlan,
    partners: ((partnerRows ?? []) as Array<{ id: string; name: string; active: boolean }>).map((p) => ({ id: p.id, name: p.name, active: p.active })),
    stops: stops.map((s) => ({ ...s, chefIds: chefIdsOf.get(s.id) ?? [], helperIds: helperIdsOf.get(s.id) ?? [], pending: pendingOf(s.id), sheet: sheetOf(s.id), ...(sharesOf.has(s.id) ? { shares: sharesOf.get(s.id) } : {}) })),
    // 外包的单：开场先后，带给合作方的 invoice 链接（lib/outsourced.ts）。还挂着的名单（外包后又派上的不会有，
    // 派单接口拦着）和欠的通知照样算。
    outsourced: outsourced.map((r) => {
      const t = r.event_start ? new Date(r.event_start) : null
      const startMin = t ? t.getUTCHours() * 60 + t.getUTCMinutes() : 0
      const mark = outsourcedMark(r.dispatch_plan)
      return {
        id: r.id,
        orderNo: r.order_no,
        name: (r.customer_name ?? "").trim() || "未留名",
        address: (r.event_address ?? "").trim(),
        time: clock(startMin),
        startMin,
        guests: orderPaidHeads(r),
        headsNote: `${r.guest_adult_count ?? 0} 大${r.guest_child_count ? ` ${r.guest_child_count} 小` : ""}`,
        outsourcedAt: mark?.at ?? null,
        outsourcedBy: mark?.by ?? null,
        note: mark?.note ?? null,
        invoiceUrl: partnerInvoiceUrl(mark?.invoice_token),
        partnerId: partnerOf.get(r.id)?.partner_id ?? null,
        partnerSettled: partnerOf.get(r.id)?.status === "paid" || partnerOf.get(r.id)?.status === "received",
        chefIds: chefIdsOf.get(r.id) ?? [],
        helperIds: helperIdsOf.get(r.id) ?? [],
        pending: pendingOf(r.id),
      }
    }),
    chefs,
    // 定位不到的单要点名，不能默默从地图上消失——那样看起来就像那天没这一场。
    // 份额页拖单（老板 2026-11-14）要在浏览器里算"这位师傅接不接得上"：和上面排班同一张车程表，
    // drive[i][j] 按 stops 的顺序，定位不到的是 null。
    drive: minutes,
    missing: stops.filter((s) => s.lat === null).map((s) => ({ name: s.name, address: s.address })),
    home: home ? { lat: home.lat, lng: home.lng, label: "家（出发点）" } : null,
    plans: plans.map(planOut),
    // 现在派的（老板 2026-11-26）：订单上现在的样子，份额页拖完单日历跟着变。一个人都没派是 null。
    actual: actualOut ? planOut(actualOut) : null,
    params: {
      busyMin: params.busyMinMinutes,
      busyMax: params.busyMaxMinutes,
      arriveEarly: params.arriveEarlyMinutes,
      lateOk: dp.late_ok_minutes,
      lateLimit: dp.late_limit_minutes,
    },
    source,
    note,
  })
}

/**
 * POST { address, value } —— 手工给一个地址钉坐标。
 *
 * OSM 在沙漠区缺街道，而那正是我们最赚钱的一块（Joshua Tree / Yucca Valley / Big Bear）。
 * 与其等它补数据，不如让老板从 Google 地图右键复制一个 Plus Code 贴进来——Plus Code
 * 本身就是坐标的另一种写法，离线就能解开，不依赖任何服务。粘经纬度也认。
 */
export async function POST(request: NextRequest) {
  const actor = await resolveAdminActor(request)
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  const supabase = createServerSupabaseClient()
  if (!supabase) return NextResponse.json({ error: "not configured" }, { status: 500 })

  let body: { address?: string; value?: string; action?: string; date?: string; key?: string; draft?: unknown; order_id?: string; on?: boolean }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 })
  }

  // 桌椅留到最后回来收（老板 2026-12-09）：只改这一单的开关，排班和份额页拖单下次读就按没桌椅算。
  if (body.action === "set_tables_later") {
    const orderId = (body.order_id ?? "").trim()
    if (!/^[0-9a-f-]{36}$/i.test(orderId) || typeof body.on !== "boolean") return NextResponse.json({ error: "order_id and on required" }, { status: 400 })
    const { error } = await supabase.from("orders").update({ tables_pickup_later: body.on }).eq("id", orderId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  // 方案草稿 / 定下最终路线（老板 2026-11-13）。草稿只存在这张表里，不动订单；
  // 定路线时浏览器先把草稿逐单写进订单（assign quiet），再来这里记 chosen_key。
  if (body.action === "save_draft" || body.action === "choose") {
    const day = (body.date ?? "").trim()
    const key = (body.key ?? "").trim().slice(0, 40)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !key) return NextResponse.json({ error: "date and key required" }, { status: 400 })
    const { data: row } = await supabase.from("dispatch_day_plans").select("chosen_key, drafts").eq("day", day).maybeSingle()
    const drafts = { ...(((row?.drafts as Record<string, unknown> | null) ?? {}) as Record<string, unknown>) }
    const now = new Date().toISOString()
    if (body.action === "save_draft") {
      if (body.draft === null) delete drafts[key]
      else {
        const clean: Record<string, string[]> = {}
        for (const [oid, ids] of Object.entries((body.draft ?? {}) as Record<string, unknown>)) {
          if (!/^[0-9a-f-]{36}$/i.test(oid) || !Array.isArray(ids)) continue
          clean[oid] = Array.from(new Set(ids.filter((x): x is string => typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x))))
        }
        drafts[key] = clean
      }
      const { error } = await supabase.from("dispatch_day_plans").upsert({ day, chosen_key: (row?.chosen_key as string | null) ?? null, drafts, updated_at: now })
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      return NextResponse.json({ ok: true })
    }
    // choose：这一版的人已经写进订单了，草稿就是订单本身，删掉。
    delete drafts[key]
    const { error } = await supabase.from("dispatch_day_plans").upsert({ day, chosen_key: key, drafts, saved_at: now, saved_by: actor.alias, updated_at: now })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }
  const address = (body.address ?? "").trim()
  const value = (body.value ?? "").trim()
  if (!address) return NextResponse.json({ error: "address required" }, { status: 400 })
  if (!value) return NextResponse.json({ error: "贴一个 Plus Code 或者经纬度" }, { status: 400 })

  let pt = parseLatLng(value)
  if (!pt) {
    const plus = parsePlusCode(value)
    if (plus?.full) {
      pt = decodePlusCode(plus.code)
    } else if (plus) {
      // 短码：拿地址本身当参考点，找不着就退到家的位置——两者都在南加州，
      // 短码省掉的那几位在这个尺度上是一样的。
      const ref = (await safeGeocode(plus.rest || address)) ?? (await safeGeocode(HOME_BASE_QUERY))
      if (ref) pt = decodePlusCode(recoverPlusCode(plus.code, ref.lat, ref.lng))
    }
  }
  if (!pt) return NextResponse.json({ error: "认不出来。Plus Code 长这样 85654G4J+24，或者贴 34.105, -116.470" }, { status: 400 })

  await supabase.from("address_geo").upsert({
    query: norm(address),
    lat: pt.lat,
    lng: pt.lng,
    label: `${value}（手工定位）`,
    found: true,
    geocoded_at: new Date().toISOString(),
  })
  // 这个地址的坐标变了，之前算过的车程作废。
  driveCache.clear()
  return NextResponse.json({ ok: true, lat: pt.lat, lng: pt.lng })
}
