// Can / can't sell check. GREEN, YELLOW or RED, with a reason and the official source link.
// Uses cached official eBay policy pages and the official VeRO participant profile list, Listofa's
// existing VeRO screen, and a live CPSC recalls API lookup. Nothing is invented: a missed or blocked
// source is reported. This is a screen, not legal advice.
const { norm } = require("./match");
const { matchPolicies, loadPolicies } = require("./policies");
const { findOfficialProfiles, officialDisclaimer, listofaScreen } = require("./vero");
const { lookalikeSourcing, styleWording } = require("./lookalike");
const { checkRecalls, DOCS: CPSC_DOCS } = require("./cpsc");

const RANK = { red: 3, yellow: 2, green: 1 };

function issue({ verdict, title, reason, proofNeeded, sourceUrl, sourceTitle, fetchedAt, kind, id }) {
  return { id: id || null, verdict, title, reason, proofNeeded: proofNeeded || null, sourceUrl, sourceTitle: sourceTitle || null, fetchedAt: fetchedAt || null, kind: kind || "policy" };
}

function collectText({ title, brand, extras }) {
  return [title, brand, extras].filter(Boolean).map(norm).join(" \n ");
}

function policyIssues(text) {
  return matchPolicies(text).map((h) => issue({ ...h, kind: "policy", id: h.id, sourceTitle: "eBay policy (cached official page)" }));
}

function veroIssues({ title, brand, lookalike }) {
  const text = collectText({ title, brand });
  const official = findOfficialProfiles(text);
  const disc = officialDisclaimer();
  const out = [];
  for (const p of official) {
    const lookalikeOfThis = lookalike && (lookalike.sourced || lookalike.style) && (
      (lookalike.brandWords || []).some((w) => String(p.matched).toLowerCase().includes(String(w).toLowerCase()) || String(w).toLowerCase().includes(String(p.matched).toLowerCase()))
      || (lookalike.style && String(lookalike.style.brand).toLowerCase() === String(p.matched).toLowerCase())
    );
    if (lookalike && lookalike.style) {
      out.push(issue({
        verdict: "red",
        title: `${p.name} has a VeRO profile, and the wording implies a look-alike`,
        reason: `eBay hosts a VeRO participant profile for ${p.name}. Listing a look-alike with wording that uses this brand can imply a connection to it. eBay's counterfeit policy does not allow "dupe" or "inspired-by [Brand]" wording that implies brand association. Sell only genuine items, or list a plain unbranded item without this brand's name, logo or trade dress.`,
        proofNeeded: "If you are selling the genuine branded item, check the rights owner's profile for any invoice, authenticity or permission they ask for. Do not use the brand name to sell a look-alike.",
        sourceUrl: p.profileUrl,
        sourceTitle: `${p.name} — official VeRO participant profile`,
        fetchedAt: disc.fetchedAt,
        kind: "vero-official",
      }));
    } else {
      out.push(issue({
        verdict: "yellow",
        title: `${p.name} has an official eBay VeRO participant profile`,
        reason: `eBay hosts a VeRO participant profile for ${p.name}. Sell only genuine items from this brand. The official VeRO profile list is not complete, but this brand is on it. ${disc.disclaimer}`,
        proofNeeded: "Read the rights owner's profile (linked) for any invoice, authenticity or permission they require. Keep your purchase proof.",
        sourceUrl: p.profileUrl,
        sourceTitle: `${p.name} — official VeRO participant profile`,
        fetchedAt: disc.fetchedAt,
        kind: "vero-official",
      }));
    }
  }

  const listofa = listofaScreen({ title, brand });
  const officialNames = new Set(official.map((p) => p.name.toLowerCase()));
  const alreadyCovered = (name) => official.some((p) => p.name.toLowerCase().includes(String(name).toLowerCase()) || String(name).toLowerCase().includes(p.matched.toLowerCase()));
  if (listofa.riskLevel === "Prohibited") {
    out.push(issue({
      verdict: "red",
      title: "Listofa's VeRO screen found prohibited wording",
      reason: listofa.reason + " " + (listofa.policyAdvice || ""),
      sourceUrl: "https://www.ebay.com/help/policies/prohibited-restricted-items/counterfeit-item-policy?id=4276",
      sourceTitle: "eBay counterfeit policy, plus Listofa's built-in VeRO screen",
      kind: "vero-listofa",
    }));
  } else if ((listofa.riskLevel === "High VeRO Risk" || listofa.riskLevel === "Moderate Risk") && listofa.isEnforcedByEbay) {
    const brands = (listofa.reason || "").split(" is a brand")[0].split(" are a brand")[0];
    if (!alreadyCovered(brands.split(",")[0].trim())) {
      const lookalikeRed = lookalike && (lookalike.sourced || lookalike.style);
      out.push(issue({
        verdict: lookalikeRed ? "red" : "yellow",
        title: lookalikeRed
          ? `${brands} is a brand Listofa flags as a VeRO enforcer, and this looks like a look-alike listing`
          : `${brands} is a brand Listofa flags as often enforcing VeRO`,
        reason: `${listofa.reason} This brand was not on the official VeRO participant profile list we cached (that list is not complete). Sell only genuine items. ${lookalikeRed ? "Do not source or list a look-alike under this brand's name, logo or trade dress." : ""}`.trim(),
        proofNeeded: "Sell only genuine items. Keep a receipt or invoice. Check eBay's VeRO profiles and the rights owner's own page if they have one.",
        sourceUrl: "https://www.ebay.com/sellercenter/resources/verified-rights-owner-profiles",
        sourceTitle: "Listofa built-in VeRO screen (not the complete official list) · eBay VeRO profiles",
        kind: "vero-listofa",
      }));
    }
  }
  return { issues: out, listofa, official, disclaimer: disc };
}

function lookalikeIssues(lookalike, { title }) {
  const out = [];
  const counterfeit = "https://www.ebay.com/help/policies/prohibited-restricted-items/counterfeit-item-policy?id=4276";
  if (lookalike.style) {
    out.push(issue({
      verdict: "red",
      title: `The wording "${lookalike.style.phrase}" can imply a brand look-alike`,
      reason: `eBay's counterfeit policy does not allow listings that use "dupe" or "inspired-by [Brand]" (or similar wording such as "${lookalike.style.brand}-style") in a way that implies the item comes from or is connected to that brand.`,
      proofNeeded: "If you are selling the genuine branded item, use the real product name only and keep proof of authenticity. If you are selling a plain unbranded item, do not use this brand's name, logo or trade dress in the title or photos.",
      sourceUrl: counterfeit,
      sourceTitle: "Counterfeit policy | eBay",
      kind: "lookalike",
    }));
  } else if (lookalike.sourced) {
    out.push(issue({
      verdict: "yellow",
      title: "Look-alike sourcing of a branded product is risky",
      reason: `The Amazon listing appears under a brand (${lookalike.brandWords.join(" ")}). Sourcing a cheaper unbranded copy and listing it in a way that could imply that brand (for example "${lookalike.brandWords[0]}-style") can run into eBay's counterfeit and intellectual property rules. List only a plain unbranded item, with no brand name, logo or trade dress, or buy and list the genuine item.`,
      proofNeeded: "Do not use the brand name in the title. Do not copy logos, distinctive shapes or packaging. If you sell the genuine item, keep the authentic invoice.",
      sourceUrl: counterfeit,
      sourceTitle: "Counterfeit policy | eBay",
      kind: "lookalike",
    }));
  }
  return out;
}

function recallIssues(recalls) {
  if (!recalls || recalls.ok === false) {
    return {
      issues: [],
      recallCheck: { ok: false, reason: recalls && recalls.reason, docs: CPSC_DOCS },
    };
  }
  const issues = [];
  for (const m of recalls.matches || []) {
    if (m.strength === "strong") {
      issues.push(issue({
        verdict: "red",
        title: "This looks like a recalled product",
        reason: `CPSC recall ${m.recallNumber || ""} (${m.date || "date not given"}): ${m.title}. eBay's product safety policy does not allow items that have been recalled by a manufacturer or government agency.${m.hazard ? ` Hazard: ${m.hazard}.` : ""}`,
        proofNeeded: null,
        sourceUrl: m.url,
        sourceTitle: `CPSC recall ${m.recallNumber || ""}`.trim(),
        kind: "recall",
      }));
    } else if (m.strength === "possible") {
      issues.push(issue({
        verdict: "yellow",
        title: "A CPSC recall may be related — check it before you list",
        reason: `A CPSC recall might be about a similar product, but it is not a sure match to this exact item. Recall ${m.recallNumber || ""} (${m.date || "date not given"}): ${m.title}. Shared words: ${m.matchedWords.join(", ")}. eBay does not allow recalled items.`,
        proofNeeded: "Open the recall notice and compare the brand, model, dates and photos. If it is the same product, do not list it.",
        sourceUrl: m.url,
        sourceTitle: `CPSC recall ${m.recallNumber || ""}`.trim(),
        kind: "recall",
      }));
    }
  }
  return { issues, recallCheck: { ok: true, matches: recalls.matches, docs: CPSC_DOCS } };
}

function pickVerdict(issues) {
  let verdict = "green";
  for (const i of issues) if ((RANK[i.verdict] || 0) > (RANK[verdict] || 0)) verdict = i.verdict;
  return verdict;
}

function greenIssue({ recallCheck, disclaimer }) {
  const recallNote = recallCheck && recallCheck.ok === false
    ? ` The CPSC recall check could not run (${recallCheck.reason || "the API did not answer"}). Check ${CPSC_DOCS} yourself.`
    : (recallCheck && recallCheck.ok ? " No matching CPSC recall was found in a live lookup." : "");
  return issue({
    verdict: "green",
    title: "No problem found on the lists we checked",
    reason: `Nothing on the cached official eBay prohibited and restricted policy lists, and no official VeRO participant profile, matched this product.${recallNote} This is a screen, not a guarantee and not legal advice. The official VeRO profile list is not complete, and eBay's rules can change. Read the linked policies if you are unsure.`,
    sourceUrl: "https://www.ebay.com/help/policies/prohibited-restricted-items/prohibited-restricted-items?id=4207",
    sourceTitle: "Prohibited and restricted items | eBay",
    fetchedAt: loadPolicies().fetchedAt,
    kind: "clear",
  });
}

/**
 * @param {{ title: string, brand?: string, brandWords?: string[], lane?: string, searchPhrase?: string, fetchImpl?: Function, skipRecalls?: boolean }} input
 */
async function checkSellability(input = {}) {
  const title = norm(input.title);
  const brand = norm(input.brand);
  if (!title && !brand) {
    return { ok: false, error: "Type a product or brand to check" };
  }
  const text = collectText({ title, brand });
  const lookalike = lookalikeSourcing({ title, brandWords: input.brandWords, lane: input.lane, searchPhrase: input.searchPhrase, draftTitle: input.draftTitle });
  const policies = policyIssues(text);
  // The brand-style policy regex is refined by lookalike.style so we don't double-count a generic "new style".
  const policyFiltered = policies.filter((p) => p.id !== "brand-style-wording" || lookalike.style);
  const vero = veroIssues({ title, brand, lookalike });
  const looks = lookalikeIssues(lookalike, { title });

  let recalls = { ok: true, matches: [], skipped: input.skipRecalls };
  if (!input.skipRecalls) {
    recalls = await checkRecalls({ title, brand, fetchImpl: input.fetchImpl });
  }
  const rec = recallIssues(recalls);

  const issues = [];
  const seen = new Set();
  for (const i of [...policyFiltered, ...vero.issues, ...looks, ...rec.issues]) {
    const key = `${i.verdict}|${i.title}|${i.sourceUrl}`;
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push(i);
  }
  issues.sort((a, b) => (RANK[b.verdict] - RANK[a.verdict]) || a.title.localeCompare(b.title));
  const verdict = pickVerdict(issues);
  if (verdict === "green") issues.push(greenIssue({ recallCheck: rec.recallCheck, disclaimer: vero.disclaimer }));

  const policiesData = loadPolicies();
  return {
    ok: true,
    verdict,
    label: verdict === "red" ? "Don't sell this" : verdict === "yellow" ? "Allowed only with conditions" : "Fine to sell (screen only)",
    issues,
    recallCheck: rec.recallCheck,
    listofa: vero.listofa,
    officialVero: vero.official,
    lookalike: { sourced: lookalike.sourced, style: lookalike.style, brandWords: lookalike.brandWords },
    sourcesCachedAt: policiesData.fetchedAt,
    note: "This is a screen based on official eBay policy pages and VeRO profiles cached on " + policiesData.fetchedAt + ", Listofa's VeRO check, and a live CPSC recall lookup. It is not legal advice and not a complete list of every rule or every rights owner.",
  };
}

function checkSellabilitySync(input = {}) {
  return checkSellability({ ...input, skipRecalls: true });
}

module.exports = { checkSellability, checkSellabilitySync, pickVerdict, RANK };
