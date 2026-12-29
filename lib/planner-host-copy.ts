// The host gets a private link. Share creates a different link for guests.
export const INVITE_STEPS = 'For guests, please tap "Share", then "Share invite link".'

export function privatePlannerMessage(link: string): string {
  return `Private planner link for you only\n${link}\n${INVITE_STEPS}`
}
