import crypto from "node:crypto";

export const config = { maxDuration: 30 };

const GEM_BASE = "https://generativelanguage." + "https://googleapis.com";
const GROQ_SPEECH = "https://api." + "groq.com" + "/openai/v1/audio/speech";
const GOOGLE_TTS = "https://translate." + "googleapis.com" + "/translate_tts";
const GOOGLE_REF = "https://translate." + "google.com" + "/";

const GEM_VOICES = { fr: "Kore", en: "Puck" };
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

async function viaGoogleFree(text, lang) {
  const tl = lang === "en" ? "en" : "fr";
  const pieces = chunkText(text, 180);
  const buffers = [];
  for (const p of pieces) {
    const u = GOOGLE_TTS + "?ie=UTF-8&tl=" + tl + "&client=tw-ob&q=" + encodeURIComponent(p);
    const r = await call(u, {
      method: "GET",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Referer": GOOGLE_REF,
      },
    }, 6000, "bytes");
    if (!r.ok) return r;
    if (r.bytes.length < 400) return fail(502, "Google TTS : audio vide");
    buffers.push(r.bytes);
  }
  return { ok: true, audio: { audio: Buffer.concat(buffers).toString("base64"), mime: "audio/mpeg" } };
}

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
  const pause = Buffer.alloc(Math.round(wavs[0].rate * 0.18) * 2);
  const parts = [];
  wavs.forEach((w, i) => { if (i) parts.push(pause); parts.push(w.pcm); });
  return { ok: true, audio: { pcm: Buffer.concat(parts).toString("base64"), rate: wavs[0].rate } };
}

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

const STYLES = {
  claire: ["Kore", ""],
  grave: ["Charon", "Dis d'une voix grave, lente et sombre : "],
  energie: ["Puck", "Dis avec énergie et conviction, comme un mentor : "],
  recit: ["Sulafat", "Raconte d'une voix posée de documentaire : "],
};
async function viaGemini(text, lang, style) {
  const key = (process.env.GEMINI_API_KEY || "").trim();
  if (!key) return fail(0, "Gemini : clé manquante");
  const [name, hint] = STYLES[style] || [GEM_VOICES[lang], ""];
  const voice = style ? name : GEM_VOICES[lang];
  if (lang === "fr") text = hint + text;
  const primary = process.env.GEMINI_TTS_MODEL || "gemini-2.5-flash-preview-tts";
  for (let k = 0; k < 2; k++) {
    const r = await geminiGenerate(primary, text, voice, key);
    if (r.ok) return r;
    if ([400, 401, 403, 429].includes(r.status)) return r;
    if (k === 0) await sleep(700);
  }
  return fail(502, "Gemini indisponible");
}

const ENGINES = { google: viaGoogleFree, groq: viaGroq, gemini: viaGemini };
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
    ? orderOf(process.env.TTS_ORDER_EN, "groq,google,gemini")
    : orderOf(process.env.TTS_ORDER_FR, "google,gemini");

  const style = STYLES[b.voice] ? b.voice : "";
  if (style && style !== "claire") order.sort((a, z) => (z === "gemini") - (a === "gemini"));
  const errors = [];
  let quota = false;
  for (const name of order) {
    const r = await ENGINES[name](text, lang, style);
    if (r.ok) return res.status(200).json({ ...r.audio, engine: name });
    if (r.status === 429) quota = true;
    errors.push(name + " " + (r.status || "") + " " + (r.text || ""));
  }
  return res.status(quota ? 429 : 502).json({ error: "Voix indisponible : " + errors.join(" | ").slice(0, 300) });
}


