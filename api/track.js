const db = async (path, opt = {}) => {
  const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/${path}`, { ...opt, headers: { apikey: process.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json", ...opt.headers } });
  if (!r.ok) throw new Error(await r.text());
  const t = await r.text(); return t ? JSON.parse(t) : null;
};
const TYPES = ["login", "video_ok", "video_fail", "credits", "code"];
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  try {
    const { id, type, n, kind, balance } = req.body || {};
    if (!/^[0-9a-f-]{36}$/i.test(id) || !TYPES.includes(type)) return res.status(400).end();
    const int = (v) => (Number.isInteger(v) && v >= 0 && v <= 100000 ? v : null);
    const since = new Date(Date.now() - 60000).toISOString();
    if ((await db(`events?select=id&user_id=eq.${id}&created_at=gt.${since}&limit=30`)).length >= 30) return res.status(429).end();
    const isNew = !(await db(`users?select=id&id=eq.${id}`)).length;
    await db("users", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ id, last_seen: new Date().toISOString(), balance: int(balance) }) });
    const rows = [{ user_id: id, type, n: int(n), kind: String(kind || "").slice(0, 20) }];
    if (isNew) rows.unshift({ user_id: id, type: "signup", n: null, kind: "" });
    await db("events", { method: "POST", body: JSON.stringify(rows) });
    res.status(204).end();
  } catch (e) { console.error(e); res.status(500).end(); }
}
