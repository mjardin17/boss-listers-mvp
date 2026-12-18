const { withSession } = require('../../../../lib/requireSessionApp');
const { recordDecision } = require('../../../../lib/cardBrainBatch');

export const runtime = 'nodejs';

async function POST_handler(request, _context, session) {
  try {
    const body = await request.json();
    const batch = await recordDecision({ tenantId: session.tenantId, batchId: body.batchId, itemId: body.itemId, action: body.action, fields: body.fields, cardId: body.cardId });
    return batch ? Response.json({ ok: true, batch }) : Response.json({ ok: false, error: 'Batch or card not found.' }, { status: 404 });
  } catch (error) {
    return Response.json({ ok: false, error: error.message || 'Could not save card decision.' }, { status: 400 });
  }
}

export const POST = withSession(POST_handler);
