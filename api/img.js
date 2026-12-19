export const config = { maxDuration: 25 };

const okHost = (h) => {
  const host = String(h || "").toLowerCase();
  return host === "pixabay.com" || host.endsWith(".pixabay.com") || host === "https://vimeo.com" || host.endsWith(".vimeocdn.com");
};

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
    const type = r.headers.get("content-type") || "application/octet-stream";
    const buf = Buffer.from(await r.arrayBuffer());
    res.setHeader("Content-Type", type);
    res.setHeader("Content-Length", String(buf.length));
    res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=86400");
    return res.status(200).send(buf);
  } catch (e) {
    return res.status(502).end("error");
  }
}
