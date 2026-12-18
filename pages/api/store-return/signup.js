const { subscribe } = require("../../../lib/storeReturn/emailList");
export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  try {
    const body = req.body || {};
    const result = await subscribe({
      email: body.email,
      consent: body.consent === true,
      source: {
        site: body.site || req.query.site,
        card: body.card || req.query.card,
        code: body.code || req.query.code,
        social: body.social || req.query.social,
        favoriteCategories: body.favoriteCategories,
      },
    });
    return res.status(200).json(result);
  } catch (error) {
    console.warn("[store-return/signup]", error.message);
    return res.status(400).json({ ok: false, error: error.message || "Could not start signup." });
  }
}
