// api/adapt.js — adapte le texte d'une vidéo du créateur pour chaque plateforme.
const TONES = {
  direct: "direct et énergique",
  pedagogue: "pédagogue et calme",
  story: "storytelling",
  fun: "drôle et léger",
};
const hits = new Map();
function tooMany(ip) {
  const now = Date.now();
  const r = (hits.get(ip) || []).filter((t) => now - t < 3600_000);
  r.push(now);
  hits.set(ip, r);
  return r.length > 10;
}
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Méthode non autorisée." });
  const ip = (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "x";
  if (tooMany(ip)) return res.status(429).json({ error: "Trop d’essais. Réessaie dans une heure." });

  const b = req.body || {};
  const text = typeof b.text === "string" ? b.text.trim().slice(0, 1500) : "";
  const link = typeof b.link === "string" && /^https?:\/\/\S+$/.test(b.link.trim()) ? b.link.trim().slice(0, 200) : "";
  if (text.length < 10) return res.status(400).json({ error: "Colle le texte de ta vidéo (10 caractères minimum)." });
  const tone = TONES[b.tone] || TONES.direct;
  const lang = b.lang === "en" ? "anglais" : "français";

  const system =
    "Tu adaptes le texte d’une vidéo courte du créateur pour plusieurs plateformes. Langue : " + lang + ". Ton : " + tone + ". " +
    "N’utilise que les idées présentes dans le texte : n’invente aucun fait, prix, résultat ni promesse. " +
    "Évite les formules creuses. Pas de lien dans tes textes. " +
    "Réponds UNIQUEMENT en JSON avec ces clés : " +
    "tiktok (légende de 100 à 250 caractères, 3 hashtags à la fin), " +
    "reels (légende de 150 à 350 caractères, 4 hashtags à la fin, une phrase qui invite à enregistrer), " +
    "shorts_title (titre de 70 caractères maximum, mot-clé au début), " +
    "shorts_desc (description de 2 phrases + 3 hashtags dont #Shorts), " +
    "x (post de 220 caractères maximum, 1 hashtag maximum).";

  try {
    const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: "Texte de la vidéo :\n" + text }] }],
        generationConfig: { maxOutputTokens: 900, temperature: 0.8, responseMimeType: "application/json", thinkingConfig: { thinkingBudget: 0 } },
      }),
    });
    if (!r.ok) return res.status(502).json({ error: "Le service est occupé. Réessaie dans un instant." });
    const data = await r.json();
    const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
    const o = JSON.parse(parts.map((p) => p.text || "").join("").replace(/```json|```/g, "").trim());
    if (!o || !o.tiktok || !o.x) throw new Error("bad");

    const s = (v) => String(v || "").trim();
    // Limites appliquées côté serveur, pour ne jamais dépasser. Le lien est ajouté ici.
    return res.status(200).json({
      tiktok: cut(s(o.tiktok), 300),
      reels: cut(s(o.reels), 500) + (link ? "\n\nLien dans la bio." : ""),
      shorts_title: cut(s(o.shorts_title), 100),
      shorts_desc: cut(s(o.shorts_desc), 600) + (link ? "\n\n" + link : ""),
      x: link ? cut(s(o.x), 250) + " " + link : cut(s(o.x), 280),
    });
  } catch (e) {
    return res.status(500).json({ error: "Génération impossible. Réessaie." });
  }
}
