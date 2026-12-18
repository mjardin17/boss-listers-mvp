const { withSession } = require('../../../../lib/requireSessionApp');
const { getOfferRules, saveOfferRules } = require('../../../../lib/cardBrainOffers');

export const runtime = 'nodejs';

async function GET_handler(_request, _context, session) {
  return Response.json({ ok: true, rules: await getOfferRules(session.tenantId) });
}
async function PUT_handler(request, _context, session) {
  if (session.role !== 'owner') return Response.json({ ok: false, error: 'Only a workspace owner can change buy-offer percentages.' }, { status: 403 });
  try {
    const rules = await saveOfferRules(session.tenantId, await request.json());
    return Response.json({ ok: true, rules });
  } catch (error) {
    return Response.json({ ok: false, error: error.message || 'Invalid buy-offer rules.' }, { status: 400 });
  }
}

export const GET = withSession(GET_handler);
export const PUT = withSession(PUT_handler);
