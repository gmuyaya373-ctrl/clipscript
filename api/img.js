// api/img.js — relais d'images Pixabay (même origine que le site : le canvas reste exportable).
export const config = { maxDuration: 20 };

const okHost = (h) => /(^|\.)pixabay\.com$/.test(h);

export default async function handler(req, res) {
  const u = String((req.query || {}).u || "");
  let url;
  try {
    url = new URL(u);
  } catch (e) {
    return res.status(400).end("bad url");
  }
  if (url.protocol !== "https:" || !okHost(url.hostname)) return res.status(400).end("host");
  try {
    const r = await fetch(url.toString());
    if (!r.ok) return res.status(502).end("upstream");
    if (!okHost(new URL(r.url).hostname)) return res.status(400).end("host");
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 6000000) return res.status(413).end("too big");
    res.setHeader("Content-Type", r.headers.get("content-type") || "image/jpeg");
    res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=86400");
    return res.status(200).send(buf);
  } catch (e) {
    return res.status(502).end("error");
  }
}
