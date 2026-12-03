// api/redeem.js — vérifie un code d'activation et renvoie le nombre de crédits.
// Variables Vercel : CODE_SECRET (obligatoire). Facultatif : UPSTASH_REDIS_REST_URL et UPSTASH_REDIS_REST_TOKEN
// pour bloquer la réutilisation d'un même code.
import crypto from "node:crypto";

const sign = (payload) => crypto.createHmac("sha256", process.env.CODE_SECRET || "").update(payload).digest("hex").slice(0, 10);
const hits = new Map();
function tooMany(ip) {
  const now = Date.now();
  const r = (hits.get(ip) || []).filter((t) => now - t < 3600_000);
  r.push(now);
  hits.set(ip, r);
  return r.length > 20;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Méthode non autorisée." });
  if (!process.env.CODE_SECRET) return res.status(500).json({ error: "Codes non configurés sur le serveur." });
  const ip = (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "x";
  if (tooMany(ip)) return res.status(429).json({ error: "Trop d’essais. Réessaie plus tard." });

  const code = String((req.body || {}).code || "").trim().toLowerCase();
  const m = /^(\d{1,4})-([0-9a-f]{6})-([0-9a-f]{10})$/.exec(code);
  if (!m) return res.status(400).json({ error: "Code invalide." });
  const credits = m[1], nonce = m[2], sig = m[3];
  const a = Buffer.from(sign(credits + "-" + nonce)), b = Buffer.from(sig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(400).json({ error: "Code invalide." });

  const U = process.env.UPSTASH_REDIS_REST_URL, T = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (U && T) {
    try {
      const r = await fetch(U + "/set/used:" + code + "/1/NX", { method: "POST", headers: { Authorization: "Bearer " + T } });
      const d = await r.json();
      if (d.result !== "OK") return res.status(400).json({ error: "Ce code a déjà été utilisé." });
    } catch (e) {
      return res.status(500).json({ error: "Vérification impossible. Réessaie." });
    }
  }
  return res.status(200).json({ credits: parseInt(credits, 10) });
}
