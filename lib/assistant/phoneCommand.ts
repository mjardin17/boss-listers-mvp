// Safe action allowlist for the phone Command surface. Posting is never allowed there.
export function isPhoneCommandAction(type: unknown): boolean {
  return type === "lounge_action" || type === "set_price";
}
