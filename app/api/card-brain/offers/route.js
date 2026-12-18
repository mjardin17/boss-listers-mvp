const { withSession } = require('../../../../lib/requireSessionApp');
const { calculateBuyOffer } = require('../../../../lib/cardBrainOffers');

export const runtime = 'nodejs';

async function POST_handler(request, _context, session) {
  try {
    const body = await request.json();
    if (!body.batchId || typeof body.batchId !== 'string') return Response.json({ ok: false, error: 'batchId is required.' }, { status: 400 });
    const categoryByItem = body.categoryByItem && typeof body.categoryByItem === 'object' ? body.categoryByItem : {};
    const offer = await calculateBuyOffer({ tenantId: session.tenantId, batchId: body.batchId, categoryByItem });
    return offer ? Response.json({ ok: true, offer }) : Response.json({ ok: false, error: 'Batch not found.' }, { status: 404 });
  } catch (error) {
    return Response.json({ ok: false, error: error.message || 'Could not prepare a buy-offer draft.' }, { status: 400 });
  }
}

export const POST = withSession(POST_handler);
