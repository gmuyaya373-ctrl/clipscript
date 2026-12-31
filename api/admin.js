import crypto from "crypto";
const E = process.env;
const db = async (path, opt = {}) => {
  const r = await fetch(`${E.SUPABASE_URL}/rest/v1/${path}`, { ...opt, headers: { apikey: E.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${E.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json", ...opt.headers } });
  if (!r.ok) throw new Error(await r.text());
  const t = await r.text(); return t ? JSON.parse(t) : null;
};
const all = async (path) => { const out = []; for (let o = 0; ; o += 1000) { const p = await db(`${path}&limit=1000&offset=${o}`); out.push(...p); if (p.length < 1000) return out; } };
const sign = (s) => crypto.createHmac("sha256", E.ADMIN_JWT_SECRET).update(s).digest("base64url");
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const cookie = (v, age) => `cs_admin=${v}; HttpOnly; Secure; SameSite=Strict; Path=/api/admin; Max-Age=${age}`;
const authed = (req) => {
  const [h, p, s] = (/cs_admin=([^;]+)/.exec(req.headers.cookie || "")?.[1] || "").split(".");
  if (!s || !same(s, sign(`${h}.${p}`))) return false;
  return JSON.parse(Buffer.from(p, "base64url")).exp > Date.now() / 1000;
};
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).end();
  if (!E.ADMIN_JWT_SECRET || E.ADMIN_JWT_SECRET.length < 32 || !E.ADMIN_EMAIL || !E.ADMIN_PASSWORD_HASH) return res.status(500).json({ error: "Variables d’environnement manquantes (secret : 32 caractères minimum)." });
  const b = req.body || {};
  try {
    if (b.action === "login") {
      const ip = encodeURIComponent(String(req.headers["x-real-ip"] || "?"));
      const since = new Date(Date.now() - 900000).toISOString();
      await db("login_attempts", { method: "POST", body: JSON.stringify({ ip }) }); // compté avant la vérification
      if ((await db(`login_attempts?select=id&ip=eq.${encodeURIComponent(ip)}&at=gt.${since}&limit=6`)).length > 5) return res.status(429).json({ error: "Trop d’essais. Attends 15 minutes." });
      const hash = crypto.createHash("sha256").update(String(b.password || "")).digest("hex");
      if (!(same(hash, E.ADMIN_PASSWORD_HASH.trim().toLowerCase()) && String(b.email).trim().toLowerCase() === E.ADMIN_EMAIL.toLowerCase())) return res.status(401).json({ error: "Identifiants incorrects." });
      await db(`login_attempts?ip=eq.${encodeURIComponent(ip)}`, { method: "DELETE" });
      const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ exp: Math.floor(Date.now() / 1000) + 7200 })}`;
      res.setHeader("Set-Cookie", cookie(`${body}.${sign(body)}`, 7200));
      return res.json({ ok: true });
    }
    if (b.action === "logout") { res.setHeader("Set-Cookie", cookie("", 0)); return res.json({ ok: true }); }
    if (!authed(req)) return res.status(401).json({ error: "Session expirée." });
    if (b.action === "history") {
      if (!/^[0-9a-f-]{36}$/i.test(b.id)) return res.status(400).end();
      return res.json(await db(`events?select=*&user_id=eq.${b.id}&order=created_at.desc&limit=200`));
    }
    if (b.action === "confirm") {
      const amount = Number(b.amount);
      if (!Number.isInteger(b.id) || !(amount > 0)) return res.status(400).json({ error: "Montant invalide." });
      await db(`events?id=eq.${b.id}&type=eq.code`, { method: "PATCH", body: JSON.stringify({ amount, confirmed: true }) });
      return res.json({ ok: true });
    }
    const [users, daily, events, sales] = await Promise.all([all("user_stats?select=*&order=created_at.desc"), db("daily_stats?select=*"), db("events?select=*&order=created_at.desc&limit=200"), all("events?select=*&type=eq.code&order=created_at.desc")]);
    res.json({ users, daily, events, sales });
  } catch (e) { console.error(e); res.status(500).json({ error: "Erreur serveur." }); }
}
