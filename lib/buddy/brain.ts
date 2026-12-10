// lib/buddy/brain.ts
// One chat turn: ask the model, let it use tools (up to a few steps), and
// return a reply plus any confirm cards. Uses the existing free-first model
// chain. Paid buddies stay held unless Buddy Lounge allows them; DeepSeek is
// the approved last backup.

import { extractJson, generateText, type AiProviderId, type ProviderOptions } from "../assistant/providerRouter";
import { TOOL_HELP, runTool, type BuddyDeps, type ProposedAction } from "./tools";
import { lessonsForPrompt, type Lesson } from "./lessons";

export type ChatTurn = { role: "user" | "buddy"; text: string };
export type BuddyContext = { page?: string; lessons: Lesson[]; allowPaid: boolean };
export type BuddyAnswer = { reply: string; actions: ProposedAction[]; navigate?: string; provider?: AiProviderId; model?: string };

const MAX_STEPS = 4;
const PAID_HELD: AiProviderId[] = ["openai", "anthropic"];

export function buildSystem(ctx: BuddyContext): string {
  const lessons = lessonsForPrompt(ctx.lessons);
  return [
    "You are the Boss Buddy, a helper inside Josh's reseller app BossListers. Talk like a friendly person, short and plain.",
    `Josh is on this page right now: ${ctx.page || "unknown"}.`,
    "Use tools to read real inventory and sales. Never invent items, prices or sales. If a tool shows nothing, say so.",
    "You can never post or change a price yourself. Use propose_post or propose_price; Josh sees a confirm card and presses Confirm.",
    "If Josh corrects you, say what you will do differently. The app saves the lesson for you.",
    lessons ? `Lessons Josh already taught you (follow them):\n${lessons}` : "",
    TOOL_HELP,
    "Always answer with one JSON object and nothing else.",
  ].filter(Boolean).join("\n\n");
}

export function providerHold(allowPaid: boolean): ProviderOptions["hold"] {
  return (p) => (PAID_HELD.includes(p) && !allowPaid ? "paid buddy held (Buddy Lounge: Allow paid buddies is off)" : null);
}

export async function buddyTurn(history: ChatTurn[], ctx: BuddyContext, deps: BuddyDeps, options: ProviderOptions = {}): Promise<BuddyAnswer> {
  const actions: ProposedAction[] = [];
  let navigate: string | undefined;
  const convo = history.slice(-12).map((t) => `${t.role === "user" ? "Josh" : "Buddy"}: ${t.text}`).join("\n");
  let scratch = "";
  let last: { provider?: AiProviderId; model?: string } = {};
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const result = await generateText(
      { system: buildSystem(ctx), prompt: `${convo}${scratch ? `\n\nTool results so far:\n${scratch}` : ""}\n\nBuddy (JSON):`, temperature: 0.3, maxTokens: 700 },
      { ...options, hold: options.hold || providerHold(ctx.allowPaid) },
    );
    last = { provider: result.provider, model: result.model };
    let parsed: any;
    try { parsed = extractJson(result.text); } catch { return { reply: String(result.text).slice(0, 600), actions, navigate, ...last }; }
    if (parsed && typeof parsed.tool === "string") {
      const outcome = await runTool(parsed.tool, parsed.args, deps);
      if (outcome.action) actions.push(outcome.action);
      if (outcome.navigate) navigate = outcome.navigate;
      scratch += `${parsed.tool}(${JSON.stringify(parsed.args || {}).slice(0, 200)}) -> ${JSON.stringify(outcome.result).slice(0, 1500)}\n`;
      continue;
    }
    const reply = typeof parsed?.reply === "string" && parsed.reply.trim() ? parsed.reply.trim() : "I'm not sure. Can you say that another way?";
    return { reply, actions, navigate, ...last };
  }
  return { reply: actions.length ? "I lined it up. Check the card below." : "I got stuck on that one. Try asking it simpler.", actions, navigate, ...last };
}
