// api/mint.js — TOI SEUL : crée un code d'activation.
// Ouvre dans ton navigateur : https://TON-SITE.vercel.app/api/mint?key=TON_ADMIN_KEY&credits=45
// Variables Vercel : ADMIN_KEY et CODE_SECRET (deux textes longs et secrets, différents l'un de l'autre).
import crypto from "node:crypto";

export default function handler(req, res) {
  const q = req.query || {};
  if (!process.env.ADMIN_KEY || !process.env.CODE_SECRET || q.key !== process.env.ADMIN_KEY) {
    return res.status(401).json({ error: "Non autorisé." });
  }
  const n = parseInt(q.credits, 10);
  if (!n || n < 1 || n > 9999) return res.status(400).json({ error: "Nombre de crédits invalide." });
  const nonce = crypto.randomBytes(3).toString("hex");
  const sig = crypto.createHmac("sha256", process.env.CODE_SECRET).update(n + "-" + nonce).digest("hex").slice(0, 10);
  return res.status(200).json({ code: n + "-" + nonce + "-" + sig });
}
