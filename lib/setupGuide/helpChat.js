// lib/setupGuide/helpChat.js
// The Setup Guide help chat: plain-words answers from a FREE model only.
//
// Rules this file enforces:
//   - Free model only. A model id must end in ":free" on OpenRouter. A
//     SETUP_HELP_MODEL that isn't free is ignored in favour of the default.
//   - No secrets in chat. A question that looks like a password, token or key
//     is refused before it reaches any model, and the answer tells the
//     customer where to paste it instead. Model replies are scrubbed the same way.
//   - No key, no problem. Without OPENROUTER_API_KEY the chat answers from a
//     fixed set of plain answers, and the guide still works in full.
//   - Model output is validated with Zod (AGENTS.md) before it is shown.

const { z } = require("zod");

const DEFAULT_HELP_MODEL = "meta-llama/llama-3.2-11b-vision-instruct:free";
const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const MAX_QUESTION_CHARS = 500;
const MAX_ANSWER_CHARS = 1200;
const STEP_IDS = ["account", "connect_sites", "auto_sync", "first_listing", "approve_listing", "see_sales"];

const requestSchema = z.object({
  question: z.string().trim().min(1, "Type a question first.").max(MAX_QUESTION_CHARS, "Keep questions under 500 characters."),
  stepId: z.enum(STEP_IDS).optional().nullable(),
});

const completionSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })).min(1),
});

const SECRET_PATTERNS = Object.freeze([
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{12,}/i,
  /\b(?:ghp|gho|github_pat|xox[abprs])[-_][A-Za-z0-9_-]{10,}/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\b[A-Za-z0-9]{32,}\b/,
  /\b[A-Z][A-Z0-9]*_[A-Z0-9_]{3,}\s*[=:]\s*\S+/,
  /\b(?:password|passwd|pwd|secret|api[\s_-]?key|access[\s_-]?token|refresh[\s_-]?token|token)\b\s*[=:]\s*\S{4,}/i,
]);

const REFUSAL =
  "Please don't paste passwords, tokens or keys here. Put them only into the matching settings field on the Connected accounts page, and I'll walk you through where that field is.";

/** Free means the OpenRouter model id ends in ":free". */
function isFreeModel(id) {
  return typeof id === "string" && /:free$/.test(id.trim());
}

/** Picks the model. Anything that is not a free model is refused, never used. */
function resolveHelpModel(env = process.env) {
  const requested = String(env.SETUP_HELP_MODEL || "").trim();
  if (!requested) return { model: DEFAULT_HELP_MODEL, fellBack: false };
  if (isFreeModel(requested)) return { model: requested, fellBack: false };
  return { model: DEFAULT_HELP_MODEL, fellBack: true };
}

function helpKeyConfigured(env = process.env) {
  return Boolean(String(env.OPENROUTER_API_KEY || "").trim());
}

function looksLikeSecret(text) {
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

/** Refuses a question that contains a secret. Nothing is forwarded or stored. */
function screenQuestion(text) {
  const parsed = requestSchema.safeParse({ question: text });
  if (!parsed.success) return { ok: false, reason: "invalid", message: parsed.error.issues[0].message };
  if (looksLikeSecret(parsed.data.question)) return { ok: false, reason: "secret", message: REFUSAL };
  return { ok: true, question: parsed.data.question };
}

/** Scrubs a model reply. Anything secret-shaped is replaced, and length is capped. */
function scrubAnswer(text) {
  let out = String(text || "").trim();
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`), "[hidden]");
  }
  return out.slice(0, MAX_ANSWER_CHARS);
}

const FAQ = Object.freeze([
  {
    match: /(password|forgot|sign ?in|log ?in|login|sign ?up|account)/i,
    answer: "Sign in on the Login page. If you forgot your password, use the reset link there. Boss Listers never asks you to send a password in chat.",
  },
  {
    match: /(ebay|etsy|shopify|tiktok|amazon|connect)/i,
    answer: "Open Connected accounts, tap Connect next to the site, sign in to that site and tap Allow. If a site says it's waiting for approval, check that site's developer or seller account for an approval email, then tap Check again.",
  },
  {
    match: /(approv|post|publish|live|go live)/i,
    answer: "Nothing goes live without you. On the Post everywhere page, tap Post and press OK in the confirm box to post for real. Cancel is a test run that posts nothing.",
  },
  {
    match: /(key|token|api|secret|env|setting)/i,
    answer: "Never type keys or tokens into chat. Connections use the Connect buttons on Connected accounts. If the server is missing a key, the guide names the setting and the owner adds it on the server. Nobody needs to paste it here.",
  },
  {
    match: /(sync|stock|quantity|inventory)/i,
    answer: "Automatic stock sync keeps quantities matching across sites. It works with eBay and Shopify today, so connect one of them first. Turn on the switch, then tap Run first sync to confirm it works.",
  },
  {
    match: /(trial|free|action|plan|pay|upgrade|limit|credit)/i,
    answer: "Your free trial covers a set number of real jobs: making a listing, publishing one, or running a sync. Your count shows at the top. Reading your listings and orders never uses it. When it runs out you can upgrade, or stay on view-only.",
  },
  {
    match: /(photo|draft|listing|omni|analy|save|item)/i,
    answer: "Take a photo in Omni-Lister, tap Analyze, check the details and tap Save as draft. A draft is not live until you approve it on the Post everywhere page.",
  },
  {
    match: /(order|sale|sold|buyer|ship)/i,
    answer: "Sales from your connected sites show on the Orders page. No sales yet is normal for a new shop.",
  },
]);

/** Plain answer from the fixed FAQ. Null when nothing matches. */
function faqAnswer(question) {
  const hit = FAQ.find((entry) => entry.match.test(question));
  return hit ? hit.answer : null;
}

function buildMessages({ question, stepContext }) {
  const context = stepContext
    ? [
        `Current step: ${stepContext.title}.`,
        `What it is: ${stepContext.what}`,
        `Where to tap: ${stepContext.where}. ${stepContext.tap}`,
        `Status: ${stepContext.status}.`,
        stepContext.blockers.length ? `Open items: ${stepContext.blockers.join(" ")}` : "No open items.",
      ].join("\n")
    : "No step is selected.";
  const system = [
    "You are the help chat for Boss Listers, a reseller app. Answer in plain words, in at most five short sentences.",
    "Never ask for a password, token, API key or secret. If a setting is needed, name the settings field and the page it is on, and say to paste it only there.",
    "Only say a step is done if the status line says done. Do not promise sales, listings or results.",
    "If you are not sure, say what the customer can check on the page.",
    "",
    context,
  ].join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: question },
  ];
}

async function callHelpModel({ apiKey, model, messages, fetchImpl }) {
  const doFetch = fetchImpl || fetch;
  const res = await doFetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ model, messages, max_tokens: 300, temperature: 0.2 }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`help model returned HTTP ${res.status}`);
  const parsed = completionSchema.safeParse(await res.json());
  if (!parsed.success) throw new Error("help model reply was not in the expected shape");
  const content = parsed.data.choices[0].message.content;
  if (!content || !content.trim()) throw new Error("help model reply was empty");
  return scrubAnswer(content);
}

/**
 * The whole help flow. Always resolves; never throws to the route.
 * @returns {{ok, source: "model"|"faq"|"fallback"|"refused"|"invalid", answer, helpAvailable, model?: string}}
 */
async function answerHelpQuestion({ question, stepId, stepContext, env = process.env, fetchImpl }) {
  const screened = screenQuestion(question);
  if (!screened.ok) {
    const source = screened.reason === "secret" ? "refused" : "invalid";
    return { ok: false, source, answer: screened.message, helpAvailable: helpKeyConfigured(env) };
  }

  const fallback = faqAnswer(screened.question)
    || "The help chat isn't turned on for this install, so I can't answer that one. Each step on this page says what to do and where to tap.";

  if (!helpKeyConfigured(env)) {
    return { ok: true, source: "faq", answer: fallback, helpAvailable: false };
  }

  const { model } = resolveHelpModel(env);
  try {
    const answer = await callHelpModel({
      apiKey: String(env.OPENROUTER_API_KEY).trim(),
      model,
      messages: buildMessages({ question: screened.question, stepContext: stepContext || null }),
      fetchImpl,
    });
    return { ok: true, source: "model", answer, helpAvailable: true, model, stepId: stepId || null };
  } catch (err) {
    // The error text is logged without the key. It is never shown to the customer.
    console.error("[setup-guide/help] model call failed:", err.message);
    return { ok: true, source: "fallback", answer: fallback, helpAvailable: true };
  }
}

module.exports = {
  DEFAULT_HELP_MODEL,
  STEP_IDS,
  isFreeModel,
  resolveHelpModel,
  helpKeyConfigured,
  looksLikeSecret,
  screenQuestion,
  scrubAnswer,
  faqAnswer,
  buildMessages,
  answerHelpQuestion,
  requestSchema,
};
