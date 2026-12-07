// What the chef shoots at every party - the same five phases the prep sheet
// (invoice repo, lib/chef-shots.ts) writes to order_photos.phase.
//
// 老板 2026-10-21：摆好的全景要拍到地垫、洋葱火山视频必拍；是生日就录唱生日歌，其他多多益善。
// 老板 2026-12-07（社媒运营计划，"同意，按照你的建议来吧"）：每场 4 个镜头，手机竖着拍、每个 10 秒左右 -
// 全景、洋葱火山，再加下锅特写和出锅特写。
export const SHOT_PHASES = ["setup", "volcano", "sizzle", "plated", "after"] as const
export type ShotPhase = (typeof SHOT_PHASES)[number]

const isShotPhase = (v: unknown): v is ShotPhase => (SHOT_PHASES as readonly unknown[]).includes(v)

/** 订单弹窗「派对照片」里每一组的名字。 */
export const SHOT_LABEL_ZH: Record<ShotPhase, string> = {
  setup: "摆好的全景",
  volcano: "洋葱火山视频",
  sizzle: "下锅特写",
  plated: "出锅特写",
  after: "生日歌 + 更多",
}

const SHOT_TAG_ZH: Record<ShotPhase, string> = { setup: "全景", volcano: "洋葱火山", sizzle: "下锅", plated: "出锅", after: "更多" }

/** 素材库小图上的短标签；不认识的归到「更多」。 */
export function shotTagZh(phase: string | null | undefined): string {
  return isShotPhase(phase) ? SHOT_TAG_ZH[phase] : SHOT_TAG_ZH.after
}

/**
 * 下锅、出锅两个镜头是 2026-12-08 的派对起才要求的（太平洋时间 0 点）。
 * 之前的派对只要求全景和洋葱火山，不能倒回去标「没传」。
 */
export const NEW_SHOTS_SINCE = "2026-12-08T08:00:00Z"

/** 这一单要求拍哪几个镜头：看它的素材是哪天传的。 */
export function requiredShots(uploadedAt: Array<string | null | undefined>): ShotPhase[] {
  const since = Date.parse(NEW_SHOTS_SINCE)
  const fourShots = uploadedAt.some((at) => at && Date.parse(at) >= since)
  return fourShots ? ["setup", "volcano", "sizzle", "plated"] : ["setup", "volcano"]
}

/** 进派对相册的镜头：摆台的空桌子默认不放，其余都放。 */
export function albumShotPhases(includeSetup: boolean): ShotPhase[] {
  return SHOT_PHASES.filter((p) => includeSetup || p !== "setup")
}
