// api/image.js — Hugging Face, puis Cloudflare (optionnel), puis Pixabay en secours.
import crypto from "node:crypto";
export const config = { maxDuration: 60 };

const MODEL = "black-forest-labs/FLUX.1-schnell";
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

const dataUrl = (buf, type) => "data:" + type + ";base64," + buf.toString("base64");

async function post(url, token, body) {
  const r = await fetch(url, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "image/jpeg" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000)
  });
  if (!r.ok) throw new Error("HTTP " + r.status + " " + (await r.text()).slice(0, 150));
  return r;
}

async function huggingFace(prompt, seed) {
  const token = (process.env.HF_TOKEN || "").trim();
  if (!token) throw new Error("HF_TOKEN absent");
  try {
    const r = await post("https://router.huggingface.co/hf-inference/models/" + MODEL, token,
      { inputs: prompt, parameters: { width: 576, height: 1024, seed } });
    const type = r.headers.get("content-type") || "";
    const buf = Buffer.from(await r.arrayBuffer());
    if (!type.startsWith("image/") || buf.length > MAX_BYTES) throw new Error("réponse invalide");
    return dataUrl(buf, type);
  } catch (e) {
    console.warn("HF hf-inference", e.message);
    // Autre fournisseur du routeur Hugging Face (nécessite des crédits).
    const r = await post("https://router.huggingface.co/nscale/v1/images/generations", token,
      { model: MODEL, prompt, size: "576x1024", response_format: "b64_json" });
    const b64 = (await r.json()).data?.[0]?.b64_json;
    if (!b64 || b64.length > MAX_BYTES * 1.37) throw new Error("réponse vide");
    return "data:image/png;base64," + b64;
  }
}

// Image carrée : l'application la recadre en 9:16.
async function cloudflare(prompt, seed) {
  const id = (process.env.CF_ACCOUNT_ID || "").trim(), token = (process.env.CF_API_TOKEN || "").trim();
  if (!id || !token) throw new Error("non configuré");
  const r = await post("https://api.cloudflare.com/client/v4/accounts/" + id + "/ai/run/@cf/black-forest-labs/flux-1-schnell",
    token, { prompt: prompt.slice(0, 2000), steps: 4, seed });
  const b64 = (await r.json()).result?.image;
  if (!b64) throw new Error("réponse vide");
  return "data:image/jpeg;base64," + b64;
}

const STOP = new Set("a an the of in on at with and or to from by is are as his her their its it very highly detailed cinematic illustration scene shot view close wide angle lighting light mood atmosphere style vertical anime manga character personnage".split(" "));

async function pixabay(prompt, seed) {
  const key = (process.env.PIXABAY_API_KEY || process.env.PIXABAY_KEY || "").trim();
  if (!key) return "";
  const drawn = /anime|manga|cartoon|dessin|character|personnage|illustration/i.test(prompt);
  const kw = prompt.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));
  for (const words of [kw.slice(0, 3), kw.slice(0, 2), kw.slice(0, 1)]) {
    if (!words.length) continue;
    try {
      const params = { key, q: (words.join(" ") + (drawn ? " anime" : "")).slice(0, 90), orientation: "vertical", safesearch: "true", per_page: "20" };
      if (drawn) params.image_type = "illustration";
      const d = await (await fetch("https://pixabay.com/api/?" + new URLSearchParams(params), { signal: AbortSignal.timeout(4000) })).json();
      if (!d.hits?.length) continue;
      const hit = d.hits[seed % d.hits.length];
      const img = await fetch(hit.largeImageURL || hit.webformatURL, { signal: AbortSignal.timeout(6000) });
      const buf = Buffer.from(await img.arrayBuffer());
      if (img.ok && buf.length < MAX_BYTES) return dataUrl(buf, img.headers.get("content-type") || "image/jpeg");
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
  let why = "";
  for (const [source, make] of [["huggingface", huggingFace], ["cloudflare", cloudflare]]) {
    try { return res.status(200).json({ image: await make(prompt, seed), source }); }
    catch (e) {
      console.warn(source, e.message);
      if (source === "huggingface") why = (e.message.match(/HTTP \d+|HF_TOKEN absent/) || ["erreur"])[0];
    }
  }
  const image = await pixabay(prompt, seed);
  if (image) return res.status(200).json({ image, source: "pixabay", note: "Image de secours (banque d'images), Hugging Face : " + why });
  return res.status(502).json({ error: "Aucun générateur d'image n'a répondu (Hugging Face : " + why + "). Réessaie ou ajoute ta photo." });
}

