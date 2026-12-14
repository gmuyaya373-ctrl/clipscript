// api/tts.js — voix off IA (Gemini TTS). Renvoie de l'audio PCM 16 bits, 24 kHz, mono (en base64).
// Variable facultative : GEMINI_TTS_MODEL (par défaut gemini-3.8-flash-lite-tts).
import crypto from "node:crypto";

export const config = { maxDuration: 30 };

const TTS_URL = "https://generativelanguage." + "googleapis.com/v1beta/interactions";
const VOICES = { fr: "Kore", en: "Puck" };

const hits = new Map();
function rateLimit(ip, max = 80, windowMs = 3600000) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < windowMs);
  if (list.length >= max) return false;
  list.push(now);
  hits.set(ip, list);
  return true;
}
function isOwner(req) {
  const k = process.env.ADMIN_KEY || "";
  const h = String(req.headers["x-admin-key"] || "");
  if (!k || !h) return false;
  const a = Buffer.from(k), b = Buffer.from(h);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const ip = (req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  if (!isOwner(req) && !rateLimit(ip)) return res.status(429).json({ error: "Trop de requêtes voix. Réessaie plus tard." });

  const key = (process.env.GEMINI_API_KEY || "").trim();
  if (!key) return res.status(500).json({ error: "Clé GEMINI_API_KEY manquante." });

  const b = req.body || {};
  const text = typeof b.text === "string" ? b.text.trim().slice(0, 400) : "";
  if (text.length < 2) return res.status(400).json({ error: "Texte requis." });
  const voice = VOICES[b.lang === "en" ? "en" : "fr"];
  const model = process.env.GEMINI_TTS_MODEL || "gemini-3.8-flash-lite-tts";

  try {
    const r = await fetch(TTS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        model,
        input: [{ type: "user_input", content: [{ type: "text", text }] }],
        response_format: { type: "audio", mime_type: "audio/l16", sample_rate: 24000 },
        generation_config: { speech_config: [{ voice }] },
      }),
    });
    if (!r.ok) {
      const t = await r.text();
      return res.status(r.status === 429 ? 429 : 502).json({ error: "Voix " + r.status + " : " + t.slice(0, 160) });
    }
    const d = await r.json();
    let data = "";
    (d.steps || []).forEach((s) => {
      (s.content || []).forEach((c) => {
        if (c && c.type === "audio" && c.data) data = c.data;
      });
    });
    if (!data) return res.status(502).json({ error: "Voix : réponse sans audio." });

    let buf = Buffer.from(data, "base64");
    if (buf.length > 44 && buf.subarray(0, 4).toString() === "RIFF") buf = buf.subarray(44);
    return res.status(200).json({ pcm: buf.toString("base64"), rate: 24000 });
  } catch (e) {
    return res.status(500).json({ error: "Voix : erreur réseau." });
  }
}
