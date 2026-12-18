const { withSession } = require('../../../../../lib/requireSessionApp');
const { getBatch } = require('../../../../../lib/cardBrainBatch');

export const runtime = 'nodejs';

async function GET_handler(_request, context, session) {
  const batch = await getBatch(session.tenantId, context.params.id);
  return batch ? Response.json({ ok: true, batch }) : Response.json({ ok: false, error: 'Batch not found.' }, { status: 404 });
}

export const GET = withSession(GET_handler);
