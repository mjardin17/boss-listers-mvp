// Safe action allowlist for the phone Command surface. Posting is never allowed there.
const PHONE_COMMAND_ACTIONS = new Set([
  "lounge_action",
  "set_price",
  "add_draft_photos",
  "draft_edit",
  "combine_lounge_group",
  "save_variation_draft",
  "group_draft_edit",
  "approve_draft",
]);

export function isPhoneCommandAction(type: unknown): boolean {
  return typeof type === "string" && PHONE_COMMAND_ACTIONS.has(type);
}
