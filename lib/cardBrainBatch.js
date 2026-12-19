// Durable, tenant-scoped Card Brain batch queue. Filesystem persistence is
// explicit: mount CARD_BRAIN_DATA_DIR on persistent storage in production.
// Photos, embeddings and downloaded card images must remain outside Git.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { identifyLocally } = require('./cardBrainLocal');
const { getCardSourcePrices } = require('./cardBrainPricing');
const { emptyCardFields, IDENTIFICATION_STATUS } = require('./cardFields');
const { isProhibitedForSale } = require('./cardSaleSafety');

const ROOT = path.resolve(process.env.CARD_BRAIN_DATA_DIR || path.join(os.tmpdir(), 'boss-listers-card-brain'));
const MAX_BATCH = positiveInt(process.env.CARD_BRAIN_MAX_BATCH, 5000);
const MAX_FILE_BYTES = positiveInt(process.env.CARD_BRAIN_MAX_FILE_BYTES, 15 * 1024 * 1024);
const MAX_TOTAL_BYTES = positiveInt(process.env.CARD_BRAIN_MAX_TOTAL_BYTES, 1024 * 1024 * 1024);
const WORKER_INTERVAL_MS = 750;
let workerRunning = false;
let workerScheduled = false;

function positiveInt(value, fallback) { const n = Number(value); return Number.isSafeInteger(n) && n > 0 ? n : fallback; }
function tenantKey(tenantId) { return crypto.createHash('sha256').update(String(tenantId)).digest('hex'); }
function tenantDir(tenantId) { return path.join(ROOT, tenantKey(tenantId)); }
function jobFile(tenantId, id) { return path.join(tenantDir(tenantId), `${id}.json`); }
function uploadFile(tenantId, id) { return path.join(tenantDir(tenantId), `upload-${id}.json`); }
function safeId(id) { return /^[a-f0-9-]{36}$/i.test(String(id || '')); }
function publicItem(item) { const { imagePath, backPath, ...visible } = item; return visible; }
function extensionFor(mime) { return ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/tiff': 'tiff' })[String(mime).toLowerCase()] || null; }
function validatedBytes(bytesInput, mime, label) {
  const bytes = Buffer.from(bytesInput || []);
  if (!bytes.length || bytes.length > MAX_FILE_BYTES) throw new Error(`${label} must be between 1 byte and ${MAX_FILE_BYTES} bytes.`);
  if (!extensionFor(mime)) throw new Error(`${label} must be a supported image (JPEG, PNG, WebP, AVIF, BMP, or TIFF).`);
  return bytes;
}
async function readJob(tenantId, id) {
  if (!safeId(id)) return null;
  try { const job = JSON.parse(await fs.readFile(jobFile(tenantId, id), 'utf8')); return job.tenantKey === tenantKey(tenantId) ? job : null; }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function atomicWrite(filePath, data) {
  const temp = `${filePath}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temp, JSON.stringify(data), { mode: 0o600 });
  await fs.rename(temp, filePath);
}
async function writeJob(job) {
  await fs.mkdir(tenantDir(job.tenantId), { recursive: true, mode: 0o700 });
  await atomicWrite(jobFile(job.tenantId, job.id), job);
}
function makeJob({ tenantId, id = crypto.randomUUID(), purpose, entries, totalBytes, uploadId = null }) {
  const items = entries.map((entry, index) => ({
    id: crypto.randomUUID(), ordinal: index + 1, filename: String(entry.name || `photo-${index + 1}`).slice(0, 180),
    status: 'queued', imagePath: entry.frontPath, backPath: entry.backPath || null, identification: null, prices: null,
    error: null, reviewRequired: false, decision: null, updatedAt: new Date().toISOString(),
  }));
  return { id, tenantId: String(tenantId), tenantKey: tenantKey(tenantId), uploadId, purpose, status: 'queued', total: items.length, completed: 0, reviewRequired: 0, totalBytes, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), items };
}

async function cleanupExpiredUploads(tenantId) {
  const dir = tenantDir(tenantId);
  let names = [];
  try { names = await fs.readdir(dir); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const name of names.filter((entry) => /^upload-[a-f0-9-]{36}\.json$/i.test(entry))) {
    const file = path.join(dir, name);
    try {
      const old = JSON.parse(await fs.readFile(file, 'utf8'));
      if (Date.now() - new Date(old.createdAt).getTime() <= 24 * 60 * 60 * 1000) continue;
      await Promise.all((old.entries || []).filter(Boolean).flatMap((entry) => [entry.frontPath, entry.backPath].filter(Boolean)).map((entry) => fs.rm(entry, { force: true }).catch(() => {})));
      await fs.rm(file, { force: true });
    } catch { /* stale malformed upload records are left for operator cleanup */ }
  }
}
async function startBatchUpload({ tenantId, total, purpose = 'identify' }) {
  const count = Number(total);
  if (!tenantId) throw new Error('A tenant is required.');
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_BATCH) throw new Error(`Batch must contain 1 to ${MAX_BATCH} photos.`);
  const id = crypto.randomUUID();
  await fs.mkdir(tenantDir(tenantId), { recursive: true, mode: 0o700 });
  await cleanupExpiredUploads(tenantId);
  const upload = { id, tenantId: String(tenantId), tenantKey: tenantKey(tenantId), total: count, purpose: purpose === 'buy_offer' ? 'buy_offer' : 'identify', entries: Array(count).fill(null), totalBytes: 0, createdAt: new Date().toISOString() };
  await atomicWrite(uploadFile(tenantId, id), upload);
  return { uploadId: id, total: count, received: 0 };
}
async function readUpload(tenantId, id) {
  if (!safeId(id)) return null;
  try {
    const upload = JSON.parse(await fs.readFile(uploadFile(tenantId, id), 'utf8'));
    if (upload.tenantKey !== tenantKey(tenantId) || Date.now() - new Date(upload.createdAt).getTime() > 24 * 60 * 60 * 1000) return null;
    return upload;
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function appendBatchUpload({ tenantId, uploadId, files }) {
  const upload = await readUpload(tenantId, uploadId);
  if (!upload) throw new Error('Upload session not found or expired.');
  if (!Array.isArray(files) || !files.length) throw new Error('Upload chunk contains no photos.');
  for (const input of files) {
    const index = Number(input.index);
    if (!Number.isSafeInteger(index) || index < 0 || index >= upload.total) throw new Error('Upload photo index is out of range.');
    const bytes = validatedBytes(input.bytes, input.mime, `Photo ${index + 1}`);
    const backBytes = input.backBytes?.length ? validatedBytes(input.backBytes, input.backMime, `Back photo ${index + 1}`) : null;
    const previous = upload.entries[index];
    const nextTotal = upload.totalBytes - (previous?.byteSize || 0) + bytes.length + (backBytes?.length || 0);
    if (nextTotal > MAX_TOTAL_BYTES) throw new Error(`Batch exceeds the ${Math.round(MAX_TOTAL_BYTES / (1024 * 1024))} MB upload limit.`);
    const frontPath = path.join(tenantDir(tenantId), `upload-${uploadId}-${index}.${extensionFor(input.mime)}`);
    const backPath = backBytes ? path.join(tenantDir(tenantId), `upload-${uploadId}-${index}-back.${extensionFor(input.backMime)}`) : null;
    const frontTemp = `${frontPath}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(frontTemp, bytes, { mode: 0o600 });
    await fs.rename(frontTemp, frontPath);
    if (backPath) {
      const backTemp = `${backPath}.${crypto.randomUUID()}.tmp`;
      await fs.writeFile(backTemp, backBytes, { mode: 0o600 });
      await fs.rename(backTemp, backPath);
    } else if (previous?.backPath) await fs.rm(previous.backPath, { force: true });
    if (previous?.backPath && previous.backPath !== backPath) await fs.rm(previous.backPath, { force: true });
    upload.entries[index] = { name: String(input.name || `photo-${index + 1}`).slice(0, 180), mime: input.mime, frontPath, backPath, byteSize: bytes.length + (backBytes?.length || 0) };
    upload.totalBytes = nextTotal;
  }
  upload.updatedAt = new Date().toISOString();
  await atomicWrite(uploadFile(tenantId, uploadId), upload);
  return { uploadId, total: upload.total, received: upload.entries.filter(Boolean).length, totalBytes: upload.totalBytes };
}
async function completeBatchUpload({ tenantId, uploadId }) {
  const dir = tenantDir(tenantId);
  try {
    for (const name of (await fs.readdir(dir)).filter((entry) => /^[a-f0-9-]{36}\.json$/i.test(entry))) {
      try {
        const existing = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'));
        if (existing.uploadId === uploadId && Array.isArray(existing.items)) return summarize(existing);
      } catch { /* inspect next record */ }
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const upload = await readUpload(tenantId, uploadId);
  if (!upload) throw new Error('Upload session not found or expired.');
  const received = upload.entries.filter(Boolean).length;
  if (received !== upload.total) throw new Error(`Upload is incomplete: ${received} of ${upload.total} photos received.`);
  const job = makeJob({ tenantId, purpose: upload.purpose, entries: upload.entries, totalBytes: upload.totalBytes, uploadId });
  await writeJob(job);
  await fs.rm(uploadFile(tenantId, uploadId), { force: true });
  scheduleWorker();
  return summarize(job);
}
async function abortBatchUpload({ tenantId, uploadId }) {
  const upload = await readUpload(tenantId, uploadId);
  if (!upload) return false;
  await Promise.all(upload.entries.filter(Boolean).flatMap((entry) => [entry.frontPath, entry.backPath].filter(Boolean)).map((file) => fs.rm(file, { force: true }).catch(() => {})));
  await fs.rm(uploadFile(tenantId, uploadId), { force: true });
  return true;
}
async function createBatch({ tenantId, files, purpose = 'identify' }) {
  if (!tenantId) throw new Error('A tenant is required.');
  if (!Array.isArray(files) || !files.length) throw new Error('Upload at least one card photo.');
  if (files.length > MAX_BATCH) throw new Error(`Batch exceeds the ${MAX_BATCH} photo limit.`);
  const id = crypto.randomUUID();
  const dir = tenantDir(tenantId);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const entries = [];
  let totalBytes = 0;
  const created = [];
  try {
    for (let i = 0; i < files.length; i += 1) {
      const input = files[i];
      const bytes = validatedBytes(input.bytes, input.mime, `Photo ${i + 1}`);
      const back = input.backBytes?.length ? validatedBytes(input.backBytes, input.backMime, `Back photo ${i + 1}`) : null;
      totalBytes += bytes.length + (back?.length || 0);
      if (totalBytes > MAX_TOTAL_BYTES) throw new Error(`Batch exceeds the ${Math.round(MAX_TOTAL_BYTES / (1024 * 1024))} MB upload limit.`);
      const frontPath = path.join(dir, `${id}-${i}.${extensionFor(input.mime)}`);
      await fs.writeFile(frontPath, bytes, { mode: 0o600, flag: 'wx' }); created.push(frontPath);
      let backPath = null;
      if (back) { backPath = path.join(dir, `${id}-${i}-back.${extensionFor(input.backMime)}`); await fs.writeFile(backPath, back, { mode: 0o600, flag: 'wx' }); created.push(backPath); }
      entries.push({ frontPath, backPath, name: input.name });
    }
  } catch (error) { await Promise.all(created.map((file) => fs.rm(file, { force: true }).catch(() => {}))); throw error; }
  const job = makeJob({ tenantId, id, purpose, entries, totalBytes });
  await writeJob(job); scheduleWorker(); return summarize(job);
}
function summarize(job) { return { id: job.id, purpose: job.purpose, status: job.status, total: job.total, completed: job.completed, reviewRequired: job.reviewRequired, totalBytes: job.totalBytes, createdAt: job.createdAt, updatedAt: job.updatedAt, items: job.items.map(publicItem) }; }
async function getBatch(tenantId, id) { const job = await readJob(tenantId, id); return job ? summarize(job) : null; }
async function getBatchImage(tenantId, id, itemId, side = 'front') {
  const job = await readJob(tenantId, id);
  const item = job?.items.find((entry) => entry.id === itemId);
  const imagePath = side === 'back' ? item?.backPath : item?.imagePath;
  if (!imagePath) return null;
  const bytes = await fs.readFile(imagePath);
  const ext = path.extname(imagePath).toLowerCase();
  const mime = ({ '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp', '.tif': 'image/tiff', '.tiff': 'image/tiff' })[ext];
  return mime ? { bytes, mime } : null;
}
async function listBatches(tenantId, limit = 20) {
  let files;
  try { files = await fs.readdir(tenantDir(tenantId)); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const jobs = [];
  for (const file of files.filter((name) => name.endsWith('.json'))) {
    try { const job = await readJob(tenantId, file.slice(0, -5)); if (job) jobs.push(job); }
    catch { /* One unreadable record does not expose another tenant. */ }
  }
  return jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit).map(summarize);
}
function scheduleWorker() {
  if (workerScheduled) return;
  workerScheduled = true;
  setTimeout(() => { workerScheduled = false; void drainQueue(); }, WORKER_INTERVAL_MS).unref?.();
}
async function tenantDirs() {
  try { return (await fs.readdir(ROOT, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => path.join(ROOT, entry.name)); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
async function drainQueue() {
  if (workerRunning) return;
  workerRunning = true;
  try {
    for (const dir of await tenantDirs()) {
      const files = (await fs.readdir(dir)).filter((file) => file.endsWith('.json'));
      for (const file of files) {
        const filePath = path.join(dir, file);
        let job;
        try { job = JSON.parse(await fs.readFile(filePath, 'utf8')); } catch { continue; }
        if (!job || !Array.isArray(job.items)) continue;
        let changed = false;
        for (const item of job.items) {
          if (item.status !== 'queued') continue;
          changed = true;
          job.status = 'processing'; item.status = 'processing'; item.updatedAt = new Date().toISOString(); job.updatedAt = item.updatedAt;
          await atomicWrite(filePath, job);
          try {
            const identification = await identifyLocally({ imagePath: item.imagePath, backPath: item.backPath, tenantId: job.tenantId, itemId: item.id });
            if (identification && identification.status === IDENTIFICATION_STATUS.CONFIRMED && identification.fields?.cardNumber && identification.fields?.set) {
              item.prohibitedForSale = isProhibitedForSale(identification.fields, identification.cardId || null);
              item.prices = item.prohibitedForSale ? null : await getCardSourcePrices(identification.fields, identification.cardId || null);
            } else if (identification) item.prices = await getCardSourcePrices(identification.fields || emptyCardFields(), identification.cardId || null, { confirmed: false });
            item.identification = identification || unknownIdentification('Local identification returned no result.');
            item.reviewRequired = item.identification.status !== IDENTIFICATION_STATUS.CONFIRMED;
            item.status = item.reviewRequired ? 'needs_review' : 'complete';
          } catch (error) {
            item.identification = unknownIdentification(error.message || 'Local identification unavailable.');
            item.status = 'needs_review'; item.reviewRequired = true; item.error = item.identification.error;
          }
          item.updatedAt = new Date().toISOString();
          job.completed = job.items.filter((entry) => ['complete', 'needs_review', 'failed'].includes(entry.status)).length;
          job.reviewRequired = job.items.filter((entry) => entry.reviewRequired && !entry.decision).length;
          job.status = job.completed === job.total ? (job.reviewRequired ? 'needs_review' : 'complete') : 'processing';
          job.updatedAt = item.updatedAt;
          await atomicWrite(filePath, job);
        }
        if (changed) return scheduleWorker();
      }
    }
  } finally { workerRunning = false; }
}
function unknownIdentification(error) { return { status: IDENTIFICATION_STATUS.UNKNOWN, confidenceScore: 0, fields: emptyCardFields(), candidates: [], evidence: null, error }; }
async function recordDecision({ tenantId, batchId, itemId, action, fields, cardId }) {
  const job = await readJob(tenantId, batchId);
  if (!job) return null;
  const item = job.items.find((row) => row.id === itemId);
  if (!item) return null;
  if (!['confirm', 'correct', 'reject'].includes(action)) throw new Error('Decision must be confirm, correct, or reject.');
  if (action === 'reject') { item.decision = { action: 'reject', at: new Date().toISOString() }; item.reviewRequired = false; }
  else {
    if (!fields || typeof fields !== 'object' || !fields.set || !fields.cardNumber || !fields.variant || !fields.language) throw new Error('Set, card number, variant/finish, and language must be explicitly confirmed before saving a match.');
    const normalized = { ...emptyCardFields(), ...fields };
    item.identification = { ...(item.identification || {}), status: IDENTIFICATION_STATUS.CONFIRMED, confidenceScore: action === 'correct' ? null : item.identification?.confidenceScore, fields: normalized, cardId: action === 'correct' ? (cardId || null) : (cardId || item.identification?.cardId || null), candidates: [] };
    item.decision = { action, at: new Date().toISOString() }; item.reviewRequired = false; item.status = 'complete';
    item.prohibitedForSale = isProhibitedForSale(normalized, item.identification.cardId || null);
    item.prices = item.prohibitedForSale ? null : await getCardSourcePrices(normalized, item.identification.cardId || null);
    await saveMemory(tenantId, item, normalized);
  }
  job.completed = job.items.filter((entry) => ['complete', 'needs_review', 'failed'].includes(entry.status)).length;
  job.reviewRequired = job.items.filter((entry) => entry.reviewRequired && !entry.decision).length;
  job.status = job.completed < job.total ? 'processing' : job.reviewRequired ? 'needs_review' : 'complete';
  job.updatedAt = new Date().toISOString(); await writeJob(job); return summarize(job);
}
async function saveMemory(tenantId, item, fields) {
  const file = path.join(tenantDir(tenantId), 'memory.json');
  let records = [];
  try { records = JSON.parse(await fs.readFile(file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') records = []; }
  const digest = crypto.createHash('sha256').update(await fs.readFile(item.imagePath)).digest('hex');
  const record = { digest, set: fields.set, cardNumber: fields.cardNumber, language: fields.language || null, variant: fields.variant || null, fields, cardId: item.identification?.cardId || null, confirmedAt: new Date().toISOString() };
  records = [record, ...records.filter((entry) => entry.digest !== digest && !(entry.set === record.set && entry.cardNumber === record.cardNumber && entry.language === record.language))].slice(0, 10000);
  await atomicWrite(file, records);
}
async function listConfirmedLessons(tenantId, limit = 100) {
  let records = [];
  try { records = JSON.parse(await fs.readFile(path.join(tenantDir(tenantId), 'memory.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return []; }
  if (!Array.isArray(records)) return [];
  return records.slice(0, Math.max(0, Math.min(1000, Number(limit) || 100))).map((record) => ({
    set: String(record.set || ''),
    cardNumber: String(record.cardNumber || ''),
    language: record.language == null ? null : String(record.language),
    variant: record.variant == null ? null : String(record.variant),
    cardId: record.cardId == null ? null : String(record.cardId),
    confirmedAt: record.confirmedAt || null,
  }));
}

async function findMemory(tenantId, imagePath, setNumberOcr) {
  let records = [];
  try { records = JSON.parse(await fs.readFile(path.join(tenantDir(tenantId), 'memory.json'), 'utf8')); } catch { return null; }
  const digest = crypto.createHash('sha256').update(await fs.readFile(imagePath)).digest('hex');
  const exact = records.find((entry) => entry.digest === digest);
  if (exact) return { fields: exact.fields, cardId: exact.cardId || null, reason: 'exact_photo' };
  if (setNumberOcr?.set && setNumberOcr?.number) {
    const found = records.find((entry) => String(entry.set).toLowerCase() === String(setNumberOcr.set).toLowerCase() && String(entry.cardNumber) === String(setNumberOcr.number));
    if (found) return { fields: found.fields, cardId: found.cardId || null, reason: 'confirmed_set_number' };
  }
  return null;
}
async function recoverQueue() {
  for (const dir of await tenantDirs()) {
    for (const file of (await fs.readdir(dir)).filter((name) => name.endsWith('.json'))) {
      const filePath = path.join(dir, file);
      try {
        const job = JSON.parse(await fs.readFile(filePath, 'utf8'));
        if (!job?.items) continue;
        let dirty = false;
        for (const item of job.items) if (item.status === 'processing') { item.status = 'queued'; dirty = true; }
        if (dirty) await atomicWrite(filePath, job);
        if (job.items.some((item) => item.status === 'queued')) scheduleWorker();
      } catch { /* keep recovering remaining jobs */ }
    }
  }
}
void recoverQueue();

module.exports = { createBatch, startBatchUpload, appendBatchUpload, completeBatchUpload, abortBatchUpload, getBatch, getBatchImage, listBatches, listConfirmedLessons, recordDecision, summarize, MAX_BATCH, MAX_FILE_BYTES, findMemory, recoverQueue };
