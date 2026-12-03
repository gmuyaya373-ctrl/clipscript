const ipHits = new Map();

function rateLimit(ip, max = 10, windowMs = 3600000) {
  const now = Date.now();
  const list = (ipHits.get(ip) || []).filter((t) => now - t < windowMs);
  if (list.length >= max) return false;
  list.push(now);
  ipHits.set(ip, list);
  return true;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const ip = (req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  if (!rateLimit(ip)) {
    return res.status(429).json({ error: "Trop de requêtes. Réessaie dans 1 heure." });
  }

  const key = process.env.GROQ_API_KEY;
  if (!key) return res.status(500).json({ error: "Configuration manquante." });

  const { title, mode, platform, duration, lang } = req.body || {};
  if (!title || typeof title !== "string" || !title.trim()) {
    return res.status(400).json({ error: "Sujet requis." });
  }

  const cleanTitle = title.trim().slice(0, 400);
  const count = duration === 15 ? 4 : duration === 60 ? 8 : 6;
  const isFr = lang !== "en";

  const plat =
    platform === "reels" ? "Instagram Reels"
    : platform === "shorts" ? "YouTube Shorts"
    : "TikTok";

  const angle =
    mode === "produit"
      ? (isFr ? "Vidéo produit : met en avant le bénéfice, la preuve sociale et un appel à l'action clair."
              : "Product video: highlight benefit, social proof and a clear call to action.")
      : (isFr ? "Contenu éducatif / divertissant court, rythmé, pensé pour la rétention."
              : "Short, punchy educational/entertaining video built for retention.");

  const prompt = isFr
    ? `Tu es un créateur francophone expert des vidéos courtes (${plat}).
Rédige un script complet de ${duration || 30} secondes sur le sujet suivant : "${cleanTitle}".
Angle : ${angle}
Réponds UNIQUEMENT en JSON valide avec cette structure exacte (sans texte autour) :
{
  "hook": "phrase d'accroche de 2 premières secondes",
  "scenes": [
    { "visual": "description courte du plan à filmer", "voice": "texte exact à dire face caméra ou en voix off" }
  ],
  "caption": "légende prête à poster sur ${plat}",
  "hashtags": ["tag1", "tag2", "tag3", "tag4", "tag5"]
}
Génère exactement ${count} scènes. Pas de guillemets typographiques. Langage naturel, direct, parlé.`
    : `You are a short-form video creator expert (${plat}).
Write a complete ${duration || 30}-second script on: "${cleanTitle}".
Angle: ${angle}
Reply ONLY with valid JSON using this exact schema (no surrounding text):
{
  "hook": "first 2-second opening hook",
  "scenes": [
    { "visual": "short shot description", "voice": "exact spoken line" }
  ],
  "caption": "ready-to-post caption for ${plat}",
  "hashtags": ["tag1", "tag2", "tag3", "tag4", "tag5"]
}
Generate exactly ${count} scenes. Natural spoken language.`;

  try {
    const r = await fetch("https://api.groq.com openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: "llama-3.3-70b-versatile",
        messages: [{ role: "user", content: prompt }],
        response_format: { type: "json_object" },
        temperature: 0.7,
      }),
    });

    if (!r.ok) {
      return res.status(502).json({ error: "Le service est occupé. Réessaie dans un instant." });
    }

    const data = await r.json();
    const raw = data?.choices?.[0]?.message?.content;
    if (!raw) return res.status(502).json({ error: "Réponse vide." });

    const parsed = JSON.parse(raw);
    return res.status(200).json(parsed);
  } catch {
    return res.status(500).json({ error: "Erreur réseau." });
  }
}
