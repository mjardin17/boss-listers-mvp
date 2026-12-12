const { requireOwnerSession } = require('../../../lib/requireSession');
const styleStudio = require('../../../tools/app-customizer/style-studio');
const { scanStoreUrls } = require('../../../tools/app-customizer/style-scan');

module.exports = async function handler(req, res) {
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  if (req.method === 'GET') return res.status(200).json({ ok: true, presets: styleStudio.readPresets() });
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return res.status(405).json({ ok: false, error: 'Use GET or POST.' }); }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    if (body.action === 'scan') {
      const urls = body.discoverTrending === true ? ['__discover_trending__'] : Array.isArray(body.urls) ? body.urls.slice(0, 5) : String(body.urls || '').split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean).slice(0, 5);
      const result = await scanStoreUrls(urls);
      return res.status(result.ok ? 200 : 400).json(result);
    }
    if (body.action === 'save') {
      const preset = styleStudio.savePreset({ name: body.name, traits: body.traits || {} });
      return res.status(201).json({ ok: true, preset, note: 'Saved design traits only. No source text, images, logos, store name or URL were saved.' });
    }
    return res.status(400).json({ ok: false, error: 'Choose scan or save.' });
  } catch (error) {
    console.error('[app-customizer/styles]', error.message);
    return res.status(400).json({ ok: false, error: error.message || 'Style Studio could not complete that request.' });
  }
};
