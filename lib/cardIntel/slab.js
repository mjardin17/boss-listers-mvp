"use strict";

// Part C (3 & 4): Graded cards (PSA, BGS, CGC, SGC, TAG, Other), company-by-grade
// table, and Slab Scan with official cert verification links and mismatch/duplicate checks.
// Rules:
// - Never use one grading company's price or grade for another.
// - Never convert one grade into another or derive a graded price from a raw price.
// - A cert number read from a photo is "read_not_verified" until checked.
// - An unverified slab is flagged and cannot be counted at graded price in an offer.

const { normalizeName, normalizeNumber } = require("../cardValue/match");
const { freeOptions } = require("../cardBatch/reader");

const GRADED_COMPANIES = Object.freeze(["PSA", "BGS", "CGC", "SGC", "TAG", "Other"]);
const STANDARD_GRADES = Object.freeze(["10", "9.5", "9", "8.5", "8", "7.5", "7", "6", "5"]);

const COMPANY_ALIASES = Object.freeze({
  psa: "PSA",
  "professional sports authenticator": "PSA",
  bgs: "BGS",
  beckett: "BGS",
  "beckett grading services": "BGS",
  cgc: "CGC",
  "cgc cards": "CGC",
  "certified guaranty company": "CGC",
  sgc: "SGC",
  "sportscard guaranty": "SGC",
  tag: "TAG",
  "technical authentication & grading": "TAG",
  other: "Other",
});

const CERT_FORMAT_PATTERNS = Object.freeze({
  PSA: /^\d{7,10}$/,
  BGS: /^\d{7,12}$/,
  CGC: /^\d{8,14}$/,
  SGC: /^\d{6,10}$/,
  TAG: /^[A-Z0-9]{6,16}$/i,
});

function normalizeCompany(value) {
  if (!value) return null;
  const key = String(value).trim().toLowerCase().replace(/\s+/g, " ");
  if (COMPANY_ALIASES[key]) return COMPANY_ALIASES[key];
  const upper = String(value).trim().toUpperCase();
  if (GRADED_COMPANIES.includes(upper)) return upper;
  return "Other";
}

function normalizeGrade(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const raw = String(value).trim().replace(/^grade\s*/i, "");
  const num = Number(raw);
  if (Number.isFinite(num) && num >= 1 && num <= 10) {
    return Number.isInteger(num) ? String(num) : String(num);
  }
  return raw.slice(0, 20);
}

function normalizeCertNumber(value) {
  if (value === null || value === undefined) return null;
  const cleaned = String(value).trim().replace(/[\s#-]+/g, "");
  return cleaned ? cleaned.slice(0, 32) : null;
}

function normalizeSubGrades(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = {};
  for (const key of ["centering", "corners", "edges", "surface"]) {
    const val = raw[key];
    if (val !== null && val !== undefined && String(val).trim() !== "") {
      const n = Number(val);
      out[key] = Number.isFinite(n) && n >= 1 && n <= 10 ? n : String(val).trim().slice(0, 10);
    }
  }
  return Object.keys(out).length ? out : null;
}

function normalizeSlabRecord(raw = {}) {
  const company = normalizeCompany(raw.company || raw.gradingCompany);
  const grade = normalizeGrade(raw.grade);
  const label = typeof raw.label === "string" && raw.label.trim() ? raw.label.trim().slice(0, 60) : null;
  const certNumber = normalizeCertNumber(raw.certNumber || raw.certificationNumber);
  const subGrades = normalizeSubGrades(raw.subGrades);
  const allowedStatuses = new Set(["read_not_verified", "verified", "mismatch", "not_found", "manual_verified"]);
  const certStatus = allowedStatuses.has(raw.certStatus)
    ? raw.certStatus
    : certNumber
      ? "read_not_verified"
      : "read_not_verified";
  return {
    company,
    grade,
    subGrades,
    label,
    certNumber,
    certStatus,
    certVerifiedAt: raw.certVerifiedAt || null,
    certSource: raw.certSource || null,
    labelCardName: raw.labelCardName || null,
    labelCardNumber: raw.labelCardNumber || null,
    labelSet: raw.labelSet || null,
  };
}

/** Official verification page URL for the grading company so the owner can check in one tap. */
function officialCertUrl(company, certNumber) {
  const normCompany = normalizeCompany(company);
  const cert = normalizeCertNumber(certNumber);
  if (!normCompany || !cert) return null;
  const enc = encodeURIComponent(cert);
  switch (normCompany) {
    case "PSA":
      return `https://www.psacard.com/cert/${enc}`;
    case "BGS":
      return `https://www.beckett.com/grading/card-lookup?item_id=${enc}&item_type=BGS`;
    case "CGC":
      return `https://www.cgccards.com/certlookup/${enc}/`;
    case "SGC":
      return `https://www.gosgc.com/cert-code-lookup?code=${enc}`;
    case "TAG":
      return `https://my.taggrading.com/card/${enc}`;
    default:
      return null;
  }
}

function isCertFormatValid(company, certNumber) {
  const normCompany = normalizeCompany(company);
  const cert = normalizeCertNumber(certNumber);
  if (!cert) return false;
  const pattern = CERT_FORMAT_PATTERNS[normCompany];
  if (!pattern) return cert.length >= 4;
  return pattern.test(cert);
}

/**
 * Clean provider slot for an official cert-check API when the owner connects one.
 * Never scrapes grading sites.
 */
async function verifySlabCert({ company, certNumber, provider = null }) {
  const normCompany = normalizeCompany(company);
  const cert = normalizeCertNumber(certNumber);
  const officialUrl = officialCertUrl(normCompany, cert);

  if (!normCompany || !cert) {
    return {
      status: "incomplete",
      verified: false,
      officialUrl,
      message: "Company and cert number are required before verifying.",
    };
  }
  if (!isCertFormatValid(normCompany, cert)) {
    return {
      status: "invalid_format",
      verified: false,
      officialUrl,
      message: `Cert number "${cert}" does not match ${normCompany}'s expected format. Check the label carefully.`,
    };
  }
  if (!provider || typeof provider.lookupCert !== "function") {
    return {
      status: "not_connected",
      verified: false,
      officialUrl,
      message: `Official ${normCompany} cert API is not connected. Open the official cert page to verify by hand.`,
    };
  }
  try {
    const result = await provider.lookupCert({ company: normCompany, certNumber: cert });
    if (!result || result.found === false) {
      return {
        status: "not_found",
        verified: false,
        officialUrl,
        message: `${normCompany} cert #${cert} was not found in the official cert API.`,
      };
    }
    return {
      status: "verified",
      verified: true,
      officialUrl,
      record: result,
      verifiedAt: new Date().toISOString(),
      message: `Verified via official ${normCompany} cert API.`,
    };
  } catch (err) {
    return {
      status: "error",
      verified: false,
      officialUrl,
      message: `Cert API check failed: ${String(err?.message || "network error").slice(0, 160)}`,
    };
  }
}

/**
 * Checks one slab against the card actually seen inside the case and against all other slabs in a collection.
 * Returns structured warnings and whether this slab blocks an offer from counting it at graded value.
 */
function auditSlab({ slab, cardSeen = null, existingCerts = [] }) {
  const normalized = normalizeSlabRecord(slab);
  const flags = [];
  const officialUrl = officialCertUrl(normalized.company, normalized.certNumber);

  if (!normalized.company || !normalized.grade) {
    flags.push({
      code: "slab_incomplete",
      blocking: true,
      text: "Grading company or grade is missing. Confirm the slab label before valuing.",
    });
  }

  if (!normalized.certNumber) {
    flags.push({
      code: "cert_missing",
      blocking: true,
      text: "Cert number was not read. Type the cert number and verify it on the company's official page.",
    });
  } else {
    if (!isCertFormatValid(normalized.company, normalized.certNumber)) {
      flags.push({
        code: "cert_invalid_format",
        blocking: true,
        text: `Cert #${normalized.certNumber} looks invalid for ${normalized.company || "this grader"}. Check for misread digits or a fake slab.`,
      });
    }
    const normKey = `${normalized.company || ""}:${normalized.certNumber.toLowerCase()}`;
    const dupCount = (existingCerts || []).filter((entry) => {
      const c = typeof entry === "string"
        ? normalizeCertNumber(entry)?.toLowerCase()
        : `${normalizeCompany(entry?.company) || ""}:${normalizeCertNumber(entry?.certNumber)?.toLowerCase() || ""}`;
      return c === normKey || c === normalized.certNumber.toLowerCase();
    }).length;
    if (dupCount > 0) {
      flags.push({
        code: "duplicate_cert",
        blocking: true,
        text: `Cert #${normalized.certNumber} is already in this collection! Check for a duplicate scan or counterfeit/cloned slab.`,
      });
    }
  }

  // Compare label card facts against the card visible inside the slab.
  if (cardSeen && (normalized.labelCardName || normalized.labelCardNumber)) {
    const labelName = normalizeName(normalized.labelCardName);
    const seenName = normalizeName(cardSeen.name || cardSeen.player);
    const labelNum = normalizeNumber(normalized.labelCardNumber);
    const seenNum = normalizeNumber(cardSeen.number || cardSeen.cardNumber);

    const nameMismatch = Boolean(labelName && seenName && !labelName.includes(seenName) && !seenName.includes(labelName));
    const numMismatch = Boolean(
      labelNum && seenNum && labelNum.split("/")[0] !== seenNum.split("/")[0]
    );
    if (nameMismatch || numMismatch) {
      flags.push({
        code: "label_card_mismatch",
        blocking: true,
        text: "The slab label and the card seen inside do not match! Check for a swapped or counterfeit slab.",
      });
    }
  }

  const isVerified = normalized.certStatus === "verified" || normalized.certStatus === "manual_verified";
  if (!isVerified) {
    flags.push({
      code: "slab_unverified",
      blocking: true,
      text: "Slab cert is read, not verified. Verify on the official cert page before counting at graded value.",
    });
  }

  return {
    slab: normalized,
    officialUrl,
    verified: isVerified,
    blocksGradedOffer: flags.some((f) => f.blocking),
    flags,
  };
}

/**
 * Builds a company-by-grade price table from exact graded quotes.
 * Rules:
 * - Only fills cells that a real source (or owner-typed quote with link+date) actually has
 *   for that exact company + grade (+ optional label).
 * - Never copies PSA to BGS/CGC/SGC/TAG, never interpolates grades, never derives from raw.
 */
function buildGradedPriceMatrix(entries = [], { grades = STANDARD_GRADES } = {}) {
  const gradeList = [...new Set([...grades, ...entries.map((e) => normalizeGrade(e?.grade)).filter(Boolean)])];
  const rows = GRADED_COMPANIES.map((company) => {
    const cells = {};
    for (const grade of gradeList) {
      const matching = (entries || []).filter((entry) => {
        if (!entry || entry.cents == null || !Number.isFinite(Number(entry.cents))) return false;
        const c = normalizeCompany(entry.company);
        const g = normalizeGrade(entry.grade);
        return c === company && g === grade;
      });
      if (!matching.length) {
        cells[grade] = { available: false, quotes: [], reason: "Not available" };
      } else {
        cells[grade] = {
          available: true,
          quotes: matching.map((m) => ({
            company,
            grade,
            label: m.label || null,
            cents: Math.round(Number(m.cents)),
            currency: m.currency || "USD",
            kind: m.kind || "market",
            source: m.source || "Unknown",
            updatedAt: m.updatedAt || null,
            link: m.link || null,
            population: m.population ?? null,
          })),
        };
      }
    }
    return { company, cells };
  });

  return { companies: GRADED_COMPANIES, grades: gradeList, rows };
}

/**
 * Looks up exact graded prices ONLY for the exact company + grade (+ label if specified).
 * Never substitutes another company or grade.
 */
function exactGradedQuotes(entries = [], { company, grade, label = null }) {
  const wantCompany = normalizeCompany(company);
  const wantGrade = normalizeGrade(grade);
  const wantLabel = label ? normalizeName(label) : null;
  if (!wantCompany || !wantGrade) return [];
  return (entries || []).filter((entry) => {
    if (!entry || entry.cents == null || !Number.isFinite(Number(entry.cents))) return false;
    if (normalizeCompany(entry.company) !== wantCompany) return false;
    if (normalizeGrade(entry.grade) !== wantGrade) return false;
    const entryLabel = entry.label ? normalizeName(entry.label) : null;
    // Black Label / Pristine must NEVER be swapped with plain Gem Mint 10 and vice versa.
    if (wantLabel !== entryLabel) return false;
    return true;
  });
}

const SLAB_SYSTEM = "You read grading slab labels and the Pokemon card inside them. Report only what is clearly printed. Never guess or fill in from memory. Return strict JSON.";
const SLAB_PROMPT = `Read this photo of a graded trading card slab. Return strict JSON:
{
  "isSlab": true|false,
  "company": "PSA"|"BGS"|"CGC"|"SGC"|"TAG"|"Other"|null,
  "grade": string|null (e.g. "10", "9.5", "9"),
  "label": string|null (e.g. "Black Label", "Pristine", "Gem Mint", "Mint", or null),
  "subGrades": {"centering": number|null, "corners": number|null, "edges": number|null, "surface": number|null}|null,
  "certNumber": string|null (exact digits/characters printed on the slab label; null if unclear),
  "labelCardName": string|null (card name printed on the grading label),
  "labelCardNumber": string|null (card number printed on the grading label),
  "labelSet": string|null (set name printed on the grading label),
  "cardSeenName": string|null (card name printed on the actual card inside the case),
  "cardSeenNumber": string|null (collector number printed on the actual card inside the case)
}
Use null whenever any character is unclear or obscured.`;

function parseSlabJson(text) {
  const raw = String(text || "").replace(/^\s*```(?:json)?/i, "").replace(/```\s*$/, "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The photo reader did not return JSON for the slab.");
  return JSON.parse(raw.slice(start, end + 1));
}

/**
 * Reads a slab label photo using the existing free-only vision pipeline.
 * Always returns certStatus: "read_not_verified".
 */
async function readSlabLabel({ photo, mediaType = "image/jpeg", generateText }) {
  if (!Buffer.isBuffer(photo) || !photo.length) throw new Error("A slab photo is required.");
  if (typeof generateText !== "function") throw new Error("Free vision reader is not configured.");
  const options = freeOptions((answer) => parseSlabJson(answer));
  const answer = await generateText({
    system: SLAB_SYSTEM,
    prompt: SLAB_PROMPT,
    temperature: 0,
    maxTokens: 1200,
    images: [{ mediaType, base64: photo.toString("base64") }],
  }, options);
  const parsed = parseSlabJson(answer.text);
  const slab = normalizeSlabRecord({
    company: parsed.company,
    grade: parsed.grade,
    label: parsed.label,
    subGrades: parsed.subGrades,
    certNumber: parsed.certNumber,
    certStatus: "read_not_verified",
    labelCardName: parsed.labelCardName,
    labelCardNumber: parsed.labelCardNumber,
    labelSet: parsed.labelSet,
  });
  const cardSeen = {
    name: parsed.cardSeenName || null,
    number: parsed.cardSeenNumber || null,
  };
  return {
    isSlab: Boolean(parsed.isSlab),
    slab,
    cardSeen,
    reader: answer.model || answer.provider || null,
    audit: auditSlab({ slab, cardSeen }),
  };
}

module.exports = {
  GRADED_COMPANIES,
  STANDARD_GRADES,
  normalizeCompany,
  normalizeGrade,
  normalizeCertNumber,
  normalizeSlabRecord,
  officialCertUrl,
  isCertFormatValid,
  verifySlabCert,
  auditSlab,
  buildGradedPriceMatrix,
  exactGradedQuotes,
  readSlabLabel,
};
