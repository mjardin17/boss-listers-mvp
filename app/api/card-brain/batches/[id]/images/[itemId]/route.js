const { withSession } = require('../../../../../../../lib/requireSessionApp');
const { getBatchImage } = require('../../../../../../../lib/cardBrainBatch');

export const runtime = 'nodejs';

async function GET_handler(request, context, session) {
  const side = new URL(request.url).searchParams.get('side') === 'back' ? 'back' : 'front';
  try {
    const image = await getBatchImage(session.tenantId, context.params.id, context.params.itemId, side);
    if (!image) return Response.json({ ok: false, error: 'Photo not found.' }, { status: 404 });
    return new Response(image.bytes, { headers: { 'content-type': image.mime, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
  } catch {
    return Response.json({ ok: false, error: 'Photo not found.' }, { status: 404 });
  }
}

export const GET = withSession(GET_handler);
