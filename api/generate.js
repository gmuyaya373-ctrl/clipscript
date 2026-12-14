// api/generate.js — script de vidéo courte (Groq) + images libres de droits (Pixabay).
import crypto from "node:crypto";

export const config = { maxDuration: 30 };

const GROQ_URL = "https://api." + "groq.com" + "/openai/v1/chat/completions";
const PIXABAY_URL = "https://pixabay." + "com/api/";

const ipHits = new Map();
function rateLimit(ip, max = 10, windowMs = 3600000) {
  const now = Date.now();
  const list = (ipHits.get(ip) || []).filter((t) => now - t < windowMs);
  if (list.length >= max) return false;
  list.push(now);
  ipHits.set(ip, list);
  return true;
}

// Le propriétaire envoie l'en-tête x-admin-key (même valeur que ADMIN_KEY sur Vercel) : jamais bloqué.
function isOwner(req) {
  const k = process.env.ADMIN_KEY || "";
  const h = String(req.headers["x-admin-key"] || "");
  if (!k || !h) return false;
  const a = Buffer.from(k), b = Buffer.from(h);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function pixabayOne(query, key) {
  const u = PIXABAY_URL + "?key=" + encodeURIComponent(key) + "&q=" + encodeURIComponent(query.slice(0, 90)) +
    "&image_type=photo&orientation=vertical&safesearch=true&per_page=5&min_width=600";
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch(u, { signal: ctl.signal });
    if (!r.ok) return "";
    const d = await r.json();
    const h = (d.hits || [])[0];
    return h ? h.largeImageURL || h.webformatURL || "" : "";
  } catch (e) {
    return "";
  } finally {
    clearTimeout(t);
  }
}

async function pixabay(keyword, key) {
  if (!key) return "";
  const first = keyword.split(" ")[0];
  return (await pixabayOne(keyword, key)) || (await pixabayOne(first, key)) || (await pixabayOne("abstract background", key));
}

const words = (s, n) => String(s || "").replace(/["“”]/g, "").trim().split(/\s+/).slice(0, n).join(" ");

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const ip = (req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  if (!isOwner(req) && !rateLimit(ip)) {
    return res.status(429).json({ error: "Trop de requêtes. Réessaie dans 1 heure." });
  }

  const key = (process.env.GROQ_API_KEY || "").trim();
  if (!key) return res.status(500).json({ error: "Clé GROQ_API_KEY manquante." });

  const b = req.body || {};
  const firstText = Object.values(b).find((v) => typeof v === "string" && v.trim().length > 1) || "";
  const rawSubject = b.topic || b.title || b.subject || b.name || b.product || b.query || firstText;
  if (!String(rawSubject).trim()) return res.status(400).json({ error: "Sujet requis." });

  const cleanTitle = String(rawSubject).trim().slice(0, 400);
  const rawPoints = typeof b.points === "string" ? b.points : typeof b.notes === "string" ? b.notes : "";
  const cleanPoints = rawPoints.trim().slice(0, 600);
  const duration = Number(b.duration) || 30;
  const count = duration <= 30 ? 4 : duration >= 60 ? 8 : 6;
  const isFr = b.lang !== "en";

  const plat = b.platform === "reels" ? "Instagram Reels" : b.platform === "shorts" ? "YouTube Shorts" : "TikTok";

  const angle = isFr
    ? "Contenu court, rythmé, pensé pour la rétention."
    : "Short, punchy video built for retention.";

  const pointsText = cleanPoints
    ? isFr
      ? "\nPoints forts réels à utiliser uniquement : " + cleanPoints
      : "\nReal key points to use only: " + cleanPoints
    : "";

  const rules = isFr
    ? "N'invente aucune caractéristique, aucun prix, aucun résultat ni aucune promesse sur le sujet. Reste général si tu manques d'informations."
    : "Do not invent any feature, price, result or promise about the subject. Stay general if information is missing.";

  const prompt = isFr
    ? `Tu es un créateur francophone expert des vidéos courtes (${plat}).
Rédige un script de ${duration} secondes sur : "${cleanTitle}".
Angle : ${angle} Ton : ${b.tone || "direct"}.${pointsText}
${rules}
Réponds UNIQUEMENT en JSON valide avec cette structure exacte :
{
  "hook": "phrase d'accroche des 2 premières secondes",
  "scenes": [
    { "screen": "TITRE COURT de 3 à 5 mots maximum affiché à l'écran (pas une consigne de tournage)", "keyword": "2 ou 3 mots simples EN ANGLAIS décrivant un visuel concret", "voice": "texte exact de la voix off en français" }
  ],
  "caption": "légende prête à poster sur ${plat}",
  "hashtags": ["tag1", "tag2", "tag3", "tag4", "tag5"]
}
Génère exactement ${count} scènes. Pas de guillemets typographiques. Langage naturel, parlé. Chaque voix fait 1 ou 2 phrases courtes.`
    : `You are a short-form video creator expert (${plat}).
Write a ${duration}-second script on: "${cleanTitle}".
Angle: ${angle} Tone: ${b.tone || "direct"}.${pointsText}
${rules}
Reply ONLY with valid JSON using this exact schema:
{
  "hook": "first 2-second opening hook",
  "scenes": [
    { "screen": "SHORT TITLE of 3 to 5 words maximum shown on screen (not a filming instruction)", "keyword": "2 or 3 simple English words describing a concrete visual", "voice": "exact voice-over text in English" }
  ],
  "caption": "ready-to-post caption for ${plat}",
  "hashtags": ["tag1", "tag2", "tag3", "tag4", "tag5"]
}
Generate exactly ${count} scenes. Natural spoken language. Each voice line is 1 or 2 short sentences.`;

  try {
    const r = await fetch(GROQ_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      body: JSON.stringify({
        model: "openai/gpt-oss-120b",
        messages: [{ role: "user", content: prompt }],
        response_format: { type: "json_object" },
        temperature: 0.7,
      }),
    });

    if (!r.ok) {
      const errTxt = await r.text();
      return res.status(502).json({ error: "Groq " + r.status + " : " + errTxt.slice(0, 140) });
    }

    const data = await r.json();
    const raw = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (!raw) return res.status(502).json({ error: "Réponse vide." });

    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed.scenes) ? parsed.scenes.slice(0, 8) : [];
    if (!list.length) return res.status(502).json({ error: "Script invalide, réessaie." });

    const scenes = list.map((s) => ({
      screen: words(s.screen, 5).slice(0, 40) || words(s.voice, 4),
      keyword: words(s.keyword, 3) || "abstract background",
      voice: String(s.voice || "").trim().slice(0, 300),
      img: "",
    }));

    const pixKey = (process.env.PIXABAY_API_KEY || "").trim();
    await Promise.all(
      scenes.map(async (s) => {
        const url = await pixabay(s.keyword, pixKey);
        s.img = url ? "/api/img?u=" + encodeURIComponent(url) : "";
      })
    );

    return res.status(200).json({
      hook: String(parsed.hook || ""),
      scenes,
      caption: String(parsed.caption || ""),
      hashtags: (Array.isArray(parsed.hashtags) ? parsed.hashtags : []).slice(0, 5).map((h) => String(h).replace(/^#/, "")),
    });
  } catch (e) {
    return res.status(500).json({ error: "Erreur réseau." });
  }
}
