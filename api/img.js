// api/img.js — relais d'images et de petites vidéos Pixabay (même origine que le site : le canvas reste exportable).
export const config = { maxDuration: 20 };

const MAX_BYTES = 4400000; // Vercel limite les réponses à environ 4,5 Mo

// pixabay.com, cdn.pixabay.com, *.pixabay.com et player.vimeo.com
const okHost = (h) => /(^|\.)pixabay\.com$/.test(h) || h === "player.vimeo.com";
const okType = (t) => /^(image|video)\//.test(t || "");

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
    const type = r.headers.get("content-type") || "";
    if (!okType(type)) return res.status(415).end("type");
    const declared = parseInt(r.headers.get("content-length") || "0", 10);
    if (declared > MAX_BYTES) return res.status(413).end("too big");
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_BYTES) return res.status(413).end("too big");
    res.setHeader("Content-Type", type);
    res.setHeader("Content-Length", String(buf.length));
    res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=86400");
    return res.status(200).send(buf);
  } catch (e) {
    return res.status(502).end("error");
  }
}
