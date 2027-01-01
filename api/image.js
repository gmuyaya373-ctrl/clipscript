// api/image.js — illustrations des scènes : Gemini, puis Pixabay. Toujours en Data URL.
import crypto from "node:crypto";
export const config = { maxDuration: 60 };

const MODELS = [process.env.GEMINI_IMAGE_MODEL, "gemini-nano-banana-2.1", "gemini-3.1-flash-lite-image"].filter(Boolean);
const MAX_BYTES = 3000000; // Vercel limite la réponse à 4,5 Mo
const hits = new Map();

function allowed(req) {
  const k = Buffer.from(process.env.ADMIN_KEY || "");
  const h = Buffer.from(String(req.headers["x-admin-key"] || ""));
  if (k.length && k.length === h.length && crypto.timingSafeEqual(k, h)) return true;
  const ip = String(req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  const list = (hits.get(ip) || []).filter((t) => Date.now() - t < 3600000);
  if (list.length >= 40) return false;
  list.push(Date.now());
  hits.set(ip, list);
  return true;
}

async function gemini(prompt) {
  const key = (process.env.GEMINI_API_KEY || "").trim();
  if (!key) return "";
  const end = Date.now() + 35000;
  for (const model of MODELS) {
    const left = end - Date.now();
    if (left < 4000) break;
    try {
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        signal: AbortSignal.timeout(left),
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt + ". Vertical 9:16 illustration, detailed, no text, no watermark." }] }],
          generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "9:16" } }
        })
      });
      if (!r.ok) { console.warn("Gemini image", model, r.status, (await r.text()).slice(0, 200)); continue; }
      const d = await r.json();
      const part = (d.candidates?.[0]?.content?.parts || []).find((p) => p.inlineData?.data);
      if (part && part.inlineData.data.length < MAX_BYTES * 1.37)
        return "data:" + part.inlineData.mimeType + ";base64," + part.inlineData.data;
    } catch (e) { console.warn("Gemini image", model, e.message); }
  }
  return "";
}

const STOP = new Set("a an the of in on at with and or to from by is are as his her their its it very highly detailed cinematic illustration scene shot view close wide angle lighting light mood atmosphere style vertical anime manga".split(" "));

async function pixabay(prompt, seed) {
  const key = (process.env.PIXABAY_API_KEY || process.env.PIXABAY_KEY || "").trim();
  if (!key) return "";
  const kw = prompt.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));
  for (const q of [kw.slice(0, 3).join(" "), kw.slice(0, 2).join(" "), kw[0], "landscape"].filter(Boolean)) {
    try {
      const url = "https://pixabay.com/api/?" + new URLSearchParams({ key, q: q.slice(0, 90), orientation: "vertical", safesearch: "true", per_page: "20" });
      const d = await (await fetch(url, { signal: AbortSignal.timeout(5000) })).json();
      if (!d.hits?.length) continue;
      const hit = d.hits[seed % d.hits.length];
      const img = await fetch(hit.largeImageURL || hit.webformatURL, { signal: AbortSignal.timeout(8000) });
      const buf = Buffer.from(await img.arrayBuffer());
      if (img.ok && buf.length < MAX_BYTES)
        return "data:" + (img.headers.get("content-type") || "image/jpeg") + ";base64," + buf.toString("base64");
    } catch (e) { console.warn("Pixabay", e.message); }
  }
  return "";
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const prompt = String(req.body?.prompt || "").trim().slice(0, 1400);
  if (prompt.length < 3) return res.status(400).json({ error: "Description manquante." });
  if (!allowed(req)) return res.status(429).json({ error: "Trop d'images. Réessaie plus tard." });
  const seed = Math.abs(parseInt(req.body?.seed, 10) || 0);
  let image = await gemini(prompt), source = "gemini";
  if (!image) { image = await pixabay(prompt, seed); source = "pixabay"; }
  if (!image) return res.status(502).json({ error: "Aucun visuel." });
  return res.status(200).json({ image, source });
}
