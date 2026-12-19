// api/tts.js — voix off IA. Plusieurs moteurs, essayés dans l'ordre, pour ne jamais rester bloqué par un quota.
//   Anglais  : groq (Orpheus), streamelements, gemini
//   Français : streamelements, gemini      (Groq n'a pas de voix française)
// On peut changer l'ordre sans modifier le code, avec les variables Vercel :
//   TTS_ORDER_FR (ex. "gemini,streamelements")   TTS_ORDER_EN (ex. "groq,gemini")
// Réponse : { pcm, rate }  (audio brut 16 bits)  ou  { audio, mime }  (fichier MP3/WAV), plus "engine".
import crypto from "node:crypto";

export const config = { maxDuration: 30 };

const GEM_BASE = "https://generativelanguage." + "googleapis.com/v1beta/";
const GROQ_SPEECH = "https://api." + "groq.com" + "/openai/v1/audio/speech";
const SE_URL = "https://api." + "streamelements.com" + "/kappa/v2/speech";

const GEM_VOICES = { fr: "Kore", en: "Puck" };
const SE_VOICES = { fr: process.env.SE_VOICE_FR || "Celine", en: process.env.SE_VOICE_EN || "Brian" };
const GROQ_MODEL = process.env.GROQ_TTS_MODEL || "canopylabs/orpheus-v1-english";
const GROQ_VOICE = process.env.GROQ_TTS_VOICE || "hannah";

const hits = new Map();
function rateLimit(ip, max = 120, windowMs = 3600000) {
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
const fail = (status, text) => ({ ok: false, status, text: String(text || "").slice(0, 160) });

// Appel HTTP avec délai maximum. mode "json" ou "bytes".
async function call(url, init, ms, mode) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { ...init, signal: ctl.signal });
    if (!r.ok) return fail(r.status, await r.text());
    if (mode === "bytes") return { ok: true, bytes: Buffer.from(await r.arrayBuffer()), type: r.headers.get("content-type") || "" };
    return { ok: true, json: await r.json() };
  } catch (e) {
    return fail(0, "délai dépassé ou réseau");
  } finally {
    clearTimeout(t);
  }
}

function pcmFrom(b64, rate) {
  let buf = Buffer.from(b64, "base64");
  if (buf.length > 44 && buf.subarray(0, 4).toString() === "RIFF") buf = buf.subarray(44);
  return { pcm: buf.toString("base64"), rate: rate || 24000 };
}

// ---------- Lecture d'un fichier WAV (16 bits) -> audio brut mono ----------
function wavToPcm(buf) {
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF") return null;
  let off = 12, fmt = null, start = -1, len = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4), size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") fmt = { ch: buf.readUInt16LE(off + 10), rate: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
    else if (id === "data") { start = off + 8; len = Math.min(size, buf.length - start); break; }
    off += 8 + size + (size & 1);
  }
  if (!fmt || start < 0 || fmt.bits !== 16 || fmt.ch < 1) return null;
  let data = buf.subarray(start, start + len - (len % (2 * fmt.ch)));
  if (fmt.ch > 1) {
    const frames = data.length / (2 * fmt.ch), mono = Buffer.alloc(frames * 2);
    for (let i = 0; i < frames; i++) {
      let sum = 0;
      for (let c = 0; c < fmt.ch; c++) sum += data.readInt16LE((i * fmt.ch + c) * 2);
      mono.writeInt16LE(Math.round(sum / fmt.ch), i * 2);
    }
    data = mono;
  }
  return { pcm: data, rate: fmt.rate };
}

// Coupe un texte en morceaux courts (Orpheus accepte peu de caractères par requête)
function chunkText(text, max) {
  if (text.length <= max) return [text];
  const parts = text.split(/(?<=[.!?…,;:])\s+/);
  const out = [];
  let cur = "";
  parts.forEach((p) => {
    if (cur && (cur + " " + p).length > max) { out.push(cur); cur = p; } else cur = cur ? cur + " " + p : p;
  });
  if (cur) out.push(cur);
  return out.flatMap((o) => {
    if (o.length <= max) return [o];
    const w = o.split(/\s+/), r = [];
    let c = "";
    w.forEach((x) => { if (c && (c + " " + x).length > max) { r.push(c); c = x; } else c = c ? c + " " + x : x; });
    if (c) r.push(c);
    return r;
  });
}

// ---------- Moteur 1 : Groq (Orpheus, anglais seulement) ----------
async function viaGroq(text, lang) {
  if (lang !== "en") return fail(0, "Groq : pas de voix française");
  const key = (process.env.GROQ_API_KEY || "").trim();
  if (!key) return fail(0, "Groq : clé manquante");
  const pieces = chunkText(text, 190);
  const results = await Promise.all(pieces.map((p) =>
    call(GROQ_SPEECH, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      body: JSON.stringify({ model: GROQ_MODEL, voice: GROQ_VOICE, input: p, response_format: "wav" }),
    }, 8000, "bytes")
  ));
  const bad = results.find((r) => !r.ok);
  if (bad) return bad;
  const wavs = results.map((r) => wavToPcm(r.bytes));
  if (wavs.some((w) => !w) || new Set(wavs.map((w) => w.rate)).size !== 1) return fail(502, "Groq : audio illisible");
  const pause = Buffer.alloc(Math.round(wavs[0].rate * 0.18) * 2); // petit silence entre deux morceaux
  const parts = [];
  wavs.forEach((w, i) => { if (i) parts.push(pause); parts.push(w.pcm); });
  return { ok: true, audio: { pcm: Buffer.concat(parts).toString("base64"), rate: wavs[0].rate } };
}

// ---------- Moteur 2 : StreamElements (voix Polly, non officiel) ----------
async function viaStreamElements(text, lang) {
  const url = SE_URL + "?voice=" + encodeURIComponent(SE_VOICES[lang]) + "&text=" + encodeURIComponent(text);
  const r = await call(url, { method: "GET" }, 6000, "bytes");
  if (!r.ok) return r;
  if (!/audio/i.test(r.type) || r.bytes.length < 800) return fail(502, "StreamElements : réponse sans audio");
  return { ok: true, audio: { audio: r.bytes.toString("base64"), mime: r.type.split(";")[0] || "audio/mpeg" } };
}

// ---------- Moteur 3 : Gemini (2.5 flash preview TTS, 2 tentatives, puis 3.8 flash lite TTS) ----------
async function geminiGenerate(model, text, voice, key) {
  const r = await call(GEM_BASE + "models/" + model + ":generateContent", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      contents: [{ parts: [{ text }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
    }),
  }, 8000, "json");
  if (!r.ok) return r;
  const parts = (r.json.candidates && r.json.candidates[0] && r.json.candidates[0].content && r.json.candidates[0].content.parts) || [];
  const inl = parts.map((p) => p.inlineData || p.inline_data).find((x) => x && x.data);
  if (!inl) return fail(502, "réponse sans audio");
  const m = /rate=(\d+)/.exec(inl.mimeType || inl.mime_type || "");
  return { ok: true, audio: pcmFrom(inl.data, m ? parseInt(m[1], 10) : 24000) };
}

async function geminiInteractions(model, text, voice, key) {
  const r = await call(GEM_BASE + "interactions", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      model,
      input: [{ type: "user_input", content: [{ type: "text", text }] }],
      response_format: { type: "audio", mime_type: "audio/l16", sample_rate: 24000 },
      generation_config: { speech_config: [{ voice }] },
    }),
  }, 8000, "json");
  if (!r.ok) return r;
  let data = "";
  (r.json.steps || []).forEach((s) => (s.content || []).forEach((c) => { if (c && c.type === "audio" && c.data) data = c.data; }));
  if (!data) return fail(502, "réponse sans audio");
  return { ok: true, audio: pcmFrom(data, 24000) };
}

async function viaGemini(text, lang) {
  const key = (process.env.GEMINI_API_KEY || "").trim();
  if (!key) return fail(0, "Gemini : clé manquante");
  const voice = GEM_VOICES[lang];
  const primary = process.env.GEMINI_TTS_MODEL || "gemini-2.5-flash-preview-tts";
  const secours = process.env.GEMINI_TTS_FALLBACK || "gemini-3.8-flash-lite-tts";
  let last = null;
  for (let k = 0; k < 2; k++) {
    const r = await geminiGenerate(primary, text, voice, key);
    if (r.ok) return r;
    last = r;
    if ([400, 401, 403, 429].includes(r.status)) break;
    if (k === 0) await sleep(700);
  }
  const f = await geminiInteractions(secours, text, voice, key);
  if (f.ok) return f;
  return last && last.status === 429 ? last : f.status === 429 ? f : last || f;
}

const ENGINES = { groq: viaGroq, streamelements: viaStreamElements, gemini: viaGemini };
const orderOf = (env, def) => (env || def).split(",").map((s) => s.trim().toLowerCase()).filter((s) => ENGINES[s]);

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const ip = (req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  if (!isOwner(req) && !rateLimit(ip)) return res.status(429).json({ error: "Trop de requêtes voix. Réessaie plus tard." });

  const b = req.body || {};
  const text = typeof b.text === "string" ? b.text.trim().slice(0, 400) : "";
  if (text.length < 2) return res.status(400).json({ error: "Texte requis." });
  const lang = b.lang === "en" ? "en" : "fr";
  const order = lang === "en"
    ? orderOf(process.env.TTS_ORDER_EN, "groq,streamelements,gemini")
    : orderOf(process.env.TTS_ORDER_FR, "streamelements,gemini");

  const errors = [];
  let quota = false;
  for (const name of order) {
    const r = await ENGINES[name](text, lang);
    if (r.ok) return res.status(200).json({ ...r.audio, engine: name });
    if (r.status === 429) quota = true;
    errors.push(name + " " + (r.status || "") + " " + (r.text || ""));
  }
  return res.status(quota ? 429 : 502).json({ error: "Voix indisponible : " + errors.join(" | ").slice(0, 300) });
}
