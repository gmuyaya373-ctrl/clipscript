// api/tts.js — voix off IA (Gemini). Renvoie de l'audio PCM 16 bits, 24 kHz, mono (en base64).
// Ordre : 1) gemini-2.5-flash-preview-tts (2 tentatives)  2) secours : gemini-3.8-flash-lite-tts.
// Variables facultatives : GEMINI_TTS_MODEL (modèle principal), GEMINI_TTS_FALLBACK (modèle de secours).
import crypto from "node:crypto";

export const config = { maxDuration: 30 };

const GEM_BASE = "https://generativelanguage." + "googleapis.com/v1beta/";
const VOICES = { fr: "Kore", en: "Puck" };
const ATTEMPT_MS = 8000;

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Appel avec délai maximum. Renvoie { ok, status, json, text }.
async function post(url, key, body) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ATTEMPT_MS);
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    if (!r.ok) return { ok: false, status: r.status, text: (await r.text()).slice(0, 160) };
    return { ok: true, status: r.status, json: await r.json() };
  } catch (e) {
    return { ok: false, status: 0, text: "délai dépassé ou réseau" };
  } finally {
    clearTimeout(t);
  }
}

function pcmFrom(b64, rate) {
  let buf = Buffer.from(b64, "base64");
  if (buf.length > 44 && buf.subarray(0, 4).toString() === "RIFF") buf = buf.subarray(44);
  return { pcm: buf.toString("base64"), rate: rate || 24000 };
}

// Modèles « generateContent » (2.5 flash preview TTS)
async function viaGenerate(model, text, voice, key) {
  const r = await post(GEM_BASE + "models/" + model + ":generateContent", key, {
    contents: [{ parts: [{ text }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
    },
  });
  if (!r.ok) return r;
  const parts = (r.json.candidates && r.json.candidates[0] && r.json.candidates[0].content && r.json.candidates[0].content.parts) || [];
  const inl = parts.map((p) => p.inlineData || p.inline_data).find((x) => x && x.data);
  if (!inl) return { ok: false, status: 502, text: "réponse sans audio" };
  const m = /rate=(\d+)/.exec(inl.mimeType || inl.mime_type || "");
  return { ok: true, audio: pcmFrom(inl.data, m ? parseInt(m[1], 10) : 24000) };
}

// Modèles « interactions » (3.8 flash lite TTS), utilisé seulement en secours
async function viaInteractions(model, text, voice, key) {
  const r = await post(GEM_BASE + "interactions", key, {
    model,
    input: [{ type: "user_input", content: [{ type: "text", text }] }],
    response_format: { type: "audio", mime_type: "audio/l16", sample_rate: 24000 },
    generation_config: { speech_config: [{ voice }] },
  });
  if (!r.ok) return r;
  let data = "";
  (r.json.steps || []).forEach((s) => (s.content || []).forEach((c) => { if (c && c.type === "audio" && c.data) data = c.data; }));
  if (!data) return { ok: false, status: 502, text: "réponse sans audio" };
  return { ok: true, audio: pcmFrom(data, 24000) };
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
  const primary = process.env.GEMINI_TTS_MODEL || "gemini-2.5-flash-preview-tts";
  const fallback = process.env.GEMINI_TTS_FALLBACK || "gemini-3.8-flash-lite-tts";

  let last = null;
  const seen429 = () => last && last.status === 429;

  // 1) Modèle principal : 2 tentatives (on ne réessaie pas si le quota est dépassé ou si la requête est refusée)
  for (let k = 0; k < 2; k++) {
    const r = await viaGenerate(primary, text, voice, key);
    if (r.ok) return res.status(200).json(r.audio);
    last = r;
    if (r.status === 429 || r.status === 400 || r.status === 401 || r.status === 403) break;
    if (k === 0) await sleep(700);
  }

  // 2) Secours : l'autre modèle (une seule tentative)
  const f = await viaInteractions(fallback, text, voice, key);
  if (f.ok) return res.status(200).json(f.audio);

  const quota = seen429() || f.status === 429;
  return res.status(quota ? 429 : 502).json({
    error: "Voix " + (quota ? "429 (quota)" : (last && last.status) || "") + " : " + ((last && last.text) || f.text || "indisponible").slice(0, 140),
  });
}
