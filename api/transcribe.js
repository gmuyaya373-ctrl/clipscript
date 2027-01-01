// api/transcribe.js — transcription française par Whisper (Groq).
export const config = { maxDuration: 30 };
const hits = new Map();

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const ip = String(req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  const list = (hits.get(ip) || []).filter((t) => Date.now() - t < 3600000);
  if (list.length >= 30) return res.status(429).json({ error: "Trop de transcriptions. Réessaie plus tard." });
  hits.set(ip, [...list, Date.now()]);
  const key = (process.env.GROQ_API_KEY || "").trim();
  if (!key) return res.status(500).json({ error: "Clé GROQ_API_KEY manquante." });
  const audio = Buffer.from(String(req.body?.audio || ""), "base64");
  if (audio.length < 1000 || audio.length > 3000000) return res.status(400).json({ error: "Audio vide ou trop gros." });
  try {
    const form = new FormData();
    form.append("file", new Blob([audio], { type: "audio/wav" }), "voix.wav");
    form.append("model", "whisper-large-v3-turbo");
    form.append("language", "fr");
    const r = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST", headers: { Authorization: "Bearer " + key }, body: form, signal: AbortSignal.timeout(25000)
    });
    if (!r.ok) return res.status(502).json({ error: "Transcription indisponible (Groq " + r.status + ")." });
    return res.status(200).json({ text: String((await r.json()).text || "").trim() });
  } catch (e) {
    return res.status(502).json({ error: "Transcription indisponible, réessaie." });
  }
}
