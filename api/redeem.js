const E = process.env;
const db = async (path, opt = {}) => {
  const r = await fetch(`${E.SUPABASE_URL}/rest/v1/${path}`, { ...opt, headers: { apikey: E.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${E.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json", ...opt.headers } });
  if (!r.ok) throw new Error(await r.text());
  const t = await r.text(); return t ? JSON.parse(t) : null;
};
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  try {
    const id = String(req.body?.id || ""), code = String(req.body?.code || "").trim().toUpperCase();
    if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[A-Z0-9-]{6,32}$/.test(code)) return res.status(400).json({ error: "Code invalide." });
    // Anti-devinette : 8 essais par 15 minutes et par adresse IP.
    const ip = encodeURIComponent("redeem:" + (req.headers["x-real-ip"] || "?"));
    const since = new Date(Date.now() - 900000).toISOString();
    await db("login_attempts", { method: "POST", body: JSON.stringify({ ip }) });
    if ((await db(`login_attempts?select=id&ip=eq.${encodeURIComponent(ip)}&at=gt.${since}&limit=9`)).length > 8) return res.status(429).json({ error: "Trop d’essais. Réessaie dans 15 minutes." });
    await db("users", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ id }) });
    // Mise à jour conditionnelle : un code ne peut être pris qu’une seule fois.
    const taken = await db(`codes?code=eq.${code}&used_by=is.null`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ used_by: id, used_at: new Date().toISOString() }) });
    let row = taken[0];
    // Même appareil après une coupure réseau : on renvoie le résultat.
    if (!row) row = (await db(`codes?select=*&code=eq.${code}&used_by=eq.${id}`))[0];
    if (!row) return res.status(400).json({ error: "Code invalide ou déjà utilisé." });
    await db(`users?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ pro: true }) });
    if (taken[0]) await db("events", { method: "POST", body: JSON.stringify({ user_id: id, type: "code", n: row.amount, kind: "redeem" }) });
    res.json({ amount: row.amount, pro: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "Service indisponible. Réessaie." }); }
}
