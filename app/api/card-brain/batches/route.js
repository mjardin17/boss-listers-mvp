const { withSession } = require('../../../../lib/requireSessionApp');
const { createBatch, startBatchUpload, appendBatchUpload, completeBatchUpload, abortBatchUpload, listBatches } = require('../../../../lib/cardBrainBatch');

export const runtime = 'nodejs';
export const maxDuration = 3600;

async function GET_handler(_request, _context, session) {
  return Response.json({ ok: true, batches: await listBatches(session.tenantId) });
}
async function POST_handler(request, _context, session) {
  try {
    const contentType = request.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const body = await request.json();
      if (body.action === 'start') {
        const upload = await startBatchUpload({ tenantId: session.tenantId, total: body.total, purpose: body.purpose });
        return Response.json({ ok: true, upload }, { status: 201 });
      }
      if (body.action === 'complete') {
        const batch = await completeBatchUpload({ tenantId: session.tenantId, uploadId: body.uploadId });
        return Response.json({ ok: true, batch }, { status: 202 });
      }
      if (body.action === 'abort') {
        const aborted = await abortBatchUpload({ tenantId: session.tenantId, uploadId: body.uploadId });
        return Response.json({ ok: true, aborted });
      }
      return Response.json({ ok: false, error: 'Use start, complete, or abort for a staged batch.' }, { status: 400 });
    }
    const form = await request.formData();
    const action = form.get('action');
    if (action === 'chunk') {
      const uploadId = String(form.get('uploadId') || '');
      const photos = form.getAll('photos');
      const backs = form.getAll('backs');
      const indices = form.getAll('indices');
      if (photos.length !== indices.length || (backs.length && backs.length !== photos.length)) return Response.json({ ok: false, error: 'Chunk photo, index, and optional back counts must match.' }, { status: 400 });
      const files = await Promise.all(photos.map(async (file, index) => {
        if (!file || typeof file.arrayBuffer !== 'function') throw new Error(`Photo ${index + 1} is not an image file.`);
        const back = backs[index] && typeof backs[index].arrayBuffer === 'function' && backs[index].size ? backs[index] : null;
        return { index: Number(indices[index]), name: file.name, mime: file.type, bytes: Buffer.from(await file.arrayBuffer()), backMime: back?.type, backBytes: back ? Buffer.from(await back.arrayBuffer()) : null };
      }));
      const progress = await appendBatchUpload({ tenantId: session.tenantId, uploadId, files });
      return Response.json({ ok: true, progress });
    }
    // Retain the single-request API for small internal callers.
    const fronts = form.getAll('photos').filter((file) => file && typeof file.arrayBuffer === 'function');
    const backs = form.getAll('backs');
    const files = await Promise.all(fronts.map(async (file, index) => {
      const back = backs[index] && typeof backs[index].arrayBuffer === 'function' && backs[index].size ? backs[index] : null;
      return { name: file.name, mime: file.type, bytes: Buffer.from(await file.arrayBuffer()), backMime: back?.type, backBytes: back ? Buffer.from(await back.arrayBuffer()) : null };
    }));
    const purpose = form.get('purpose') === 'buy_offer' ? 'buy_offer' : 'identify';
    const batch = await createBatch({ tenantId: session.tenantId, files, purpose });
    return Response.json({ ok: true, batch }, { status: 202 });
  } catch (error) {
    const status = /limit|must be|upload at least|unsupported|tenant|required|incomplete|out of range|not found/i.test(error.message) ? 400 : 500;
    return Response.json({ ok: false, error: error.message || 'Batch upload failed.' }, { status });
  }
}

export const GET = withSession(GET_handler);
export const POST = withSession(POST_handler);
