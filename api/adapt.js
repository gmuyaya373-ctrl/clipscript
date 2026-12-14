import crypto from "node:crypto";
// api/adapt.js — adapte le texte d'une vidéo du créateur pour chaque plateforme.
const TONES = {
  direct: "direct et énergique",
  pedagogue: "pédagogue et calme",
  story: "storytelling",
  fun: "drôle et léger",
};


function isOwner(req) {
  const k = process.env.ADMIN_KEY || "";
  const h = String(req.headers["x-admin-key"] || "");
  if (!k || !h) return false;
  const a = Buffer.from(k), b = Buffer.from(h);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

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
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const ip = (req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  if (!isOwner(req) && tooMany(ip)) return res.status(429).json({ error: "Trop d'essais. Réessaie dans 1h." });

  const key = (process.env.GROQ_API_KEY || "").trim();
  if (!key) return res.status(500).json({ error: "Configuration manquante." });

  const b = req.body || {};
  const text = typeof b.text === "string" ? b.text.trim().slice(0, 1500) : "";
  const link = typeof b.link === "string" && /^https?:\/\/\S+$/.test(b.link.trim()) ? b.link.trim().slice(0, 300) : "";
  if (text.length < 10) return res.status(400).json({ error: "Colle le texte de ta vidéo (au moins 10 caractères)." });

  const tone = TONES[b.tone] || TONES.direct;
  const lang = b.lang === "en" ? "anglais" : "français";

  const system =
    "Tu adaptes le texte d'une vidéo courte du créateur pour plusieurs plateformes en " + lang + ". Ton : " + tone + ". " +
    "N'utilise que les idées présentes dans le texte : n'invente aucun fait, aucune promesse. " +
    "Évite les formules creuses. Pas de lien dans tes textes. " +
    "Réponds UNIQUEMENT en JSON valide avec ces clés exactes : " +
    "\"tiktok\" (légende de 100 à 250 caractères, 3 hashtags à la fin), " +
    "\"reels\" (légende de 150 à 350 caractères, 4 hashtags à la fin, une phrase engageante), " +
    "\"shorts_title\" (titre de 70 caractères maximum, mot-clé au début), " +
    "\"shorts_desc\" (description de 2 phrases + 3 hashtags dont #Shorts), " +
    "\"x\" (post de 220 caractères maximum, 1 hashtag maximum).";

  const groqUrl = "https://api." + "groq.com" + "/openai/v1/chat/completions";

  try {
    const r = await fetch(groqUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: "openai/gpt-oss-120b",
        messages: [
          { role: "system", content: system },
          { role: "user", content: "Texte de la vidéo :\n" + text },
        ],
        response_format: { type: "json_object" },
        temperature: 0.8,
        max_tokens: 900,
      }),
    });

    if (!r.ok) return res.status(502).json({ error: "Le service est occupé. Réessaie dans un instant." });
    const data = await r.json();
    const raw = data?.choices?.[0]?.message?.content;
    if (!raw) return res.status(502).json({ error: "Réponse vide." });

    const o = JSON.parse(raw);
    if (!o.tiktok || !o.x) throw new Error("bad");

    const s = (v) => String(v || "").trim();
    return res.status(200).json({
      tiktok: cut(s(o.tiktok), 300),
      reels: cut(s(o.reels), 500) + (link ? "\n\nLien dans la bio : " + link : ""),
      shorts_title: cut(s(o.shorts_title), 100),
      shorts_desc: cut(s(o.shorts_desc), 600) + (link ? "\n\n" + link : ""),
      x: cut(s(o.x), 260) + (link ? "\n" + link : ""),
    });
  } catch {
    return res.status(502).json({ error: "Impossible de générer maintenant. Réessaie." });
  }
}
