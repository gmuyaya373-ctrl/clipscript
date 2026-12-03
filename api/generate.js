// api/generate.js — la clé reste ici (variable Vercel GEMINI_API_KEY), jamais dans la page.
const TONES = {
  direct: "direct et énergique, avec une accroche choc",
  pedagogue: "pédagogue et calme",
  story: "storytelling, comme une petite histoire vécue",
  fun: "drôle et léger",
};
const PLATS = {
  tiktok: { name: "TikTok", cta: "le lien est dans ma bio" },
  reels: { name: "Instagram Reels", cta: "le lien est dans ma bio" },
  shorts: { name: "YouTube Shorts", cta: "le lien est dans la description" },
};

const hits = new Map();
function tooMany(ip) {
  const now = Date.now();
  const r = (hits.get(ip) || []).filter((t) => now - t < 3600_000);
  r.push(now);
  hits.set(ip, r);
  return r.length > 10;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Méthode non autorisée." });
  const ip = (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "x";
  if (tooMany(ip)) return res.status(429).json({ error: "Trop d’essais. Réessaie dans une heure." });

  const b = req.body || {};
  const product = typeof b.product === "string" ? b.product.trim().slice(0, 120) : "";
  const notes = typeof b.notes === "string" ? b.notes.trim().slice(0, 400) : "";
  if (product.length < 2) return res.status(400).json({ error: "Écris le nom du produit." });
  const plat = PLATS[b.platform] || PLATS.tiktok;
  const tone = TONES[b.tone] || TONES.direct;
  const secs = [30, 45, 60].includes(b.duration) ? b.duration : 45;
  const scenes = secs === 30 ? 4 : secs === 45 ? 5 : 7;
  const lang = b.lang === "en" ? "anglais" : "français";

  const system =
    "Tu écris des scripts de vidéos courtes pour " + plat.name + ". Langue : " + lang + ". Ton : " + tone + ". " +
    "Durée visée : " + secs + " secondes, soit " + scenes + " scènes. " +
    "Chaque scène a un texte court affiché à l’écran (6 mots max) et une phrase de voix off. " +
    "La première scène est une accroche de moins de 10 mots. La dernière scène dit que " + plat.cta + ". " +
    "RÈGLE ABSOLUE : n’invente aucune fonction, aucun prix, aucun résultat ni aucune promesse sur le produit. " +
    "Utilise uniquement les infos données ; sinon reste général et honnête. " +
    "Évite les formules creuses (« dans un monde en constante évolution », « en conclusion »). " +
    "Réponds UNIQUEMENT en JSON : {\"hook\":string,\"scenes\":[{\"screen\":string,\"voice\":string}],\"caption\":string,\"hashtags\":[string]}. " +
    "La légende fait 2 phrases maximum ; 5 hashtags maximum, sans le symbole #.";

  try {
    const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: "Produit : " + product + (notes ? "\nInfos fournies : " + notes : "") }] }],
        generationConfig: { maxOutputTokens: 900, temperature: 0.8, responseMimeType: "application/json", thinkingConfig: { thinkingBudget: 0 } },
      }),
    });
    if (!r.ok) return res.status(502).json({ error: "Le service est occupé. Réessaie dans un instant." });
    const data = await r.json();
    const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
    const raw = parts.map((p) => p.text || "").join("").replace(/```json|```/g, "").trim();
    const out = JSON.parse(raw);
    if (!out || !Array.isArray(out.scenes) || !out.scenes.length) throw new Error("bad");
    return res.status(200).json({
      hook: String(out.hook || ""),
      scenes: out.scenes.slice(0, 8).map((s) => ({ screen: String(s.screen || ""), voice: String(s.voice || "") })),
      caption: String(out.caption || ""),
      hashtags: (out.hashtags || []).slice(0, 5).map((h) => String(h).replace(/^#/, "")),
    });
  } catch (e) {
    return res.status(500).json({ error: "Génération impossible. Réessaie." });
  }
}
