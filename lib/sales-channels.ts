// 全渠道建设进度（老板 2026-12-14「要统一在工作台管理上」）。One row per channel in public.sales_channels;
// the workbench 渠道 tab and `desk patrol` read and write it through /api/admin/sales-channels.

export const CHANNEL_STATUSES = ["live", "review", "draft", "building", "applied", "inquiry", "owner_todo", "paused", "declined", "planned"] as const
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number]

export const STATUS_LABELS: Record<ChannelStatus, string> = {
  live: "在线",
  review: "平台审核中",
  draft: "草稿",
  building: "在搭",
  applied: "已申请",
  inquiry: "问过，等回信",
  owner_todo: "等老板操作",
  paused: "暂停",
  declined: "不做",
  planned: "以后再做",
}

export const NEXT_OWNERS = ["owner", "ads", "desk", "social", "outreach", "platform"] as const
export type NextOwner = (typeof NEXT_OWNERS)[number]

export const OWNER_LABELS: Record<NextOwner, string> = {
  owner: "老板",
  ads: "广告会话",
  desk: "客服",
  social: "社媒会话",
  outreach: "外联会话",
  platform: "等平台",
}

export const KIND_LABELS: Record<string, string> = {
  own: "自有渠道",
  ads: "付费广告",
  review: "点评 / 商家页",
  social: "社交平台",
  marketplace: "预订平台",
  partner: "合作方",
}
export const KIND_ORDER = ["marketplace", "social", "review", "ads", "own", "partner"]

export type ChannelPage = { label: string; url?: string; doc?: string; status?: string }

export type SalesChannel = {
  key: string
  label: string
  kind: string
  status: ChannelStatus
  pages: ChannelPage[]
  next_step: string | null
  next_owner: NextOwner | null
  commission: string | null
  inbox: string | null
  patrol: boolean
  last_patrol_at: string | null
  last_patrol_by: string | null
  last_patrol_note: string | null
  lead_channels: string[]
  acq_channels: string[]
  acq_subchannels: string[]
  sort: number
  notes: string | null
  updated_at: string
  updated_by: string | null
}

export type SalesChannelStats = {
  leads_30: number
  leads_60: number
  orders_30: number
  orders_60: number
  adults_60: number
  quoted_60_cents: number
  last_in_at: string | null
  last_out_at: string | null
  /** Open leads whose last platform message is the customer's, 30+ minutes old. */
  waiting: number
}

export type SalesChannelRow = SalesChannel & { stats: SalesChannelStats | null }

/** The desk patrols each live inbox every 30 minutes; past this the patrol counts as missed. */
export const PATROL_STALE_MS = 75 * 60 * 1000

/** Has numbers of its own (phone / e-mail are how a lead reaches us, not where it came from). */
export function hasNumbers(c: Pick<SalesChannel, "lead_channels" | "acq_channels">): boolean {
  return c.lead_channels.length > 0 || c.acq_channels.length > 0
}
