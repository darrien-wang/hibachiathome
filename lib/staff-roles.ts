/**
 * 员工分类：厨师上门做饭，后勤备货（按订单人头结，不派单）。
 * 学徒、临时工（老板 2026-12-07）也是上门做饭的人，派单、结算都和厨师一样走，
 * 只是在名单里分开看；分类只是标签，不改派单和结算规则。
 */
export type StaffRole = "chef" | "apprentice" | "temp" | "logistics"
export const STAFF_ROLES: readonly StaffRole[] = ["chef", "apprentice", "temp", "logistics"]
export const ROLE_LABELS: Record<StaffRole, string> = { chef: "厨师", apprentice: "学徒", temp: "临时工", logistics: "后勤" }
/** 库里的 role 读成四类之一；认不出的当厨师。 */
export const roleOf = (r: string | null | undefined): StaffRole => (STAFF_ROLES as readonly string[]).includes(String(r)) ? (r as StaffRole) : "chef"
