const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const crypto = require('node:crypto');
const { IDENTIFICATION_STATUS, emptyCardFields } = require('./cardFields');
const execFileAsync = promisify(execFile);
const RUNNER = path.join(process.cwd(), 'scripts', 'card_brain_local.py');

async function identifyLocally({ imagePath, backPath, tenantId }) {
  let output;
  try {
    ({ stdout: output } = await execFileAsync(process.env.CARD_BRAIN_PYTHON || 'python3', [
      RUNNER, 'identify', imagePath, ...(backPath ? [backPath] : []),
    ], { timeout: Number(process.env.CARD_BRAIN_ITEM_TIMEOUT_MS) || 3_600_000, maxBuffer: 2 * 1024 * 1024, env: process.env }));
  } catch (error) {
    const message = error.code === 'ENOENT'
      ? 'Local Card Brain is not configured. Install the Python requirements and set CARD_BRAIN_MODEL_PATH and CARD_BRAIN_INDEX_PATH; this card was sent to review.'
      : String(error.stderr || error.message || 'Local identification failed').slice(0, 500);
    return unknown(message);
  }
  let result;
  try { result = JSON.parse(output); } catch { return unknown('Local identification returned unreadable output.'); }
  if (result.error) return unknown(result.error, result.evidence || null);
  if (!Array.isArray(result.candidates) || !result.candidates.length) return unknown('No confident catalog match; manual review required.', result.evidence || null);
  const fields = { ...emptyCardFields(), ...result.candidates[0].fields };
  const { findMemory } = require('./cardBrainBatch');
  const topCandidate = result.candidates[0];
  const memory = await findMemory(tenantId, imagePath, {
    set: result.setNumberOcr?.number && String(result.setNumberOcr.number) === String(topCandidate.fields?.cardNumber) ? topCandidate.fields?.set : null,
    number: result.setNumberOcr?.number,
  });
  if (memory) {
    return {
      status: IDENTIFICATION_STATUS.CONFIRMED,
      confidenceScore: null,
      fields: memory.fields,
      candidates: [],
      cardId: memory.cardId || null,
      evidence: { ...(result.evidence || {}), memoryMatch: memory.reason, sha256: await digestFile(imagePath) },
    };
  }
  const exactNumber = Boolean(result.setNumberOcr?.number && String(result.setNumberOcr.number) === String(fields.cardNumber));
  const minSimilarity = Number(process.env.CARD_BRAIN_MIN_COSINE || 0.93);
  const minMargin = Number(process.env.CARD_BRAIN_MIN_MARGIN || 0.06);
  const similarity = Number(result.candidates[0].similarity);
  const margin = Number(result.candidates[0].margin);
  const variantSeen = fields.variant !== null || fields.edition !== null;
  const languageRead = fields.language !== null;
  const gradeStatusRead = fields.graded !== null && (fields.graded === false || (fields.gradingCompany && fields.grade));
  const autoConfirm = process.env.CARD_BRAIN_ALLOW_AUTO_CONFIRM === 'true' && !result.frontBackNumberConflict && exactNumber && Number.isFinite(similarity) && similarity >= minSimilarity && margin >= minMargin && variantSeen && languageRead && gradeStatusRead;
  return {
    status: autoConfirm ? IDENTIFICATION_STATUS.CONFIRMED : IDENTIFICATION_STATUS.NEEDS_REVIEW,
    confidenceScore: null, // cosine similarity is not a calibrated probability
    fields,
    candidates: result.candidates.slice(0, 3).map((candidate) => ({ ...candidate.fields, similarity: candidate.similarity, cardId: candidate.cardId })),
    cardId: result.candidates[0].cardId || null,
    evidence: { ...(result.evidence || {}), autoConfirmChecks: { enabled: process.env.CARD_BRAIN_ALLOW_AUTO_CONFIRM === 'true', exactCardNumberOcr: exactNumber, similarityThresholdMet: Number.isFinite(similarity) && similarity >= minSimilarity, marginThresholdMet: margin >= minMargin, variantRead: variantSeen, languageRead, gradeStatusRead } },
  };
}
function unknown(error, evidence = null) {
  return { status: IDENTIFICATION_STATUS.UNKNOWN, confidenceScore: 0, fields: emptyCardFields(), candidates: [], evidence, error };
}
async function digestFile(file) {
  const fs = require('node:fs/promises');
  return crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
}
module.exports = { identifyLocally };
