// api/generate.js — ClipScript Prime V2
// Génération de scripts (Groq) + visuels Pixabay
// Modes : IA, custom, visual, montage, pro_video

import crypto from "node:crypto";

export const config = { maxDuration: 30 };

const GROQ_URL = "https://api." + "groq.com" + "/openai/v1/chat/completions";
const PIXABAY_URL = "https://pixabay." + "com/api/";
const PIXABAY_VIDEOS = PIXABAY_URL + "videos/";
const GROQ_MODEL = "openai/gpt-oss-120b";

const MAX_VIDEO_BYTES = 2500000;
const HARD_VIDEO_BYTES = 4200000;

function makeLimiter(max, windowMs = 3600000) {
  const hits = new Map();

  return (ip) => {
    const now = Date.now();
    const list = (hits.get(ip) || []).filter(
      (t) => now - t < windowMs
    );

    if (list.length >= max) return false;

    list.push(now);
    hits.set(ip, list);

    return true;
  };
}

const genLimit = makeLimiter(10);
const visLimit = makeLimiter(60);

// ---------- ADMIN ----------

function isOwner(req) {
  const k = process.env.ADMIN_KEY || "";
  const h = String(req.headers["x-admin-key"] || "");

  if (!k || !h) return false;

  const a = Buffer.from(k);
  const b = Buffer.from(h);

  return (
    a.length === b.length &&
    crypto.timingSafeEqual(a, b)
  );
}

// ---------- HELPERS ----------

const words = (s, n) =>
  String(s || "")
    .replace(/["“”]/g, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, n)
    .join(" ");

const countWords = (s) =>
  String(s).trim()
    ? String(s).trim().split(/\s+/).length
    : 0;

const uniq = (a) => [
  ...new Set(
    a.map((s) => String(s || "").trim()).filter(Boolean)
  )
];

const proxy = (u) =>
  u ? "/api/img?u=" + encodeURIComponent(u) : "";

const cleanStyle = (s) =>
  ["photo", "anime", "video"].includes(s)
    ? s
    : "photo";

// ---------- PIXABAY ----------

function qs(p) {
  return Object.keys(p)
    .filter((k) => p[k] !== undefined && p[k] !== "")
    .map(
      (k) =>
        encodeURIComponent(k) +
        "=" +
        encodeURIComponent(p[k])
    )
    .join("&");
}

async function getJson(url, deadline) {
  if (Date.now() > deadline) return null;

  const ctl = new AbortController();

  const t = setTimeout(() => ctl.abort(), 4000);

  try {
    const r = await fetch(url, {
      signal: ctl.signal
    });

    if (!r.ok) return null;

    return await r.json();

  } catch (e) {
    return null;

  } finally {
    clearTimeout(t);
  }
}

async function searchImage(
  q,
  key,
  type,
  pick,
  lang,
  deadline
) {
  const url =
    PIXABAY_URL +
    "?" +
    qs({
      key,
      q: q.slice(0, 90),
      image_type: type,
      orientation: "vertical",
      safesearch: "true",
      per_page: 10,
      min_width: 600,
      lang: lang && lang !== "en" ? lang : ""
    });

  const d = await getJson(url, deadline);

  const hits = (d && d.hits) || [];

  if (!hits.length) return "";

  const h = hits[pick % hits.length];

  return h.largeImageURL || h.webformatURL || "";
}

// ---------- VIDEO PIXABAY ----------

function videoVariant(hit) {
  const v = hit && hit.videos;

  if (!v) return "";

  for (const k of ["medium", "small", "tiny"]) {
    const x = v[k];

    if (
      x &&
      x.url &&
      x.size > 0 &&
      x.size <= MAX_VIDEO_BYTES
    ) {
      return x.url;
    }
  }

  const t = v.tiny;

  if (
    t &&
    t.url &&
    t.size > 0 &&
    t.size <= HARD_VIDEO_BYTES
  ) {
    return t.url;
  }

  return "";
}

async function searchVideo(
  q,
  key,
  pick,
  lang,
  deadline
) {
  const url =
    PIXABAY_VIDEOS +
    "?" +
    qs({
      key,
      q: q.slice(0, 90),
      safesearch: "true",
      per_page: 10,
      lang: lang && lang !== "en" ? lang : ""
    });

  const d = await getJson(url, deadline);

  const list = ((d && d.hits) || [])
    .map(videoVariant)
    .filter(Boolean);

  if (!list.length) return "";

  return list[pick % list.length];
}

// ---------- VISUAL SEARCH ----------

function chainFor(style, keyword, theme, strict) {
  const first = keyword.split(" ")[0];

  if (style === "anime") {
    return uniq([
      keyword + " anime",
      theme && theme + " anime",
      keyword + " illustration",
      theme && theme + " illustration",
      !strict && "anime scenery"
    ]);
  }

  if (style === "video") {
    return uniq([
      keyword,
      theme,
      first
    ]);
  }

  return uniq([
    keyword,
    theme,
    first,
    !strict && "abstract background"
  ]);
}

async function visualFor(
  keyword,
  theme,
  style,
  key,
  pick,
  lang,
  deadline,
  strict
) {
  const out = {
    img: "",
    video: ""
  };

  if (!key) return out;

  const langs =
    lang && lang !== "en"
      ? ["en", lang]
      : ["en"];

  if (style === "video") {
    for (const q of chainFor(
      "video",
      keyword,
      theme,
      strict
    )) {
      for (const l of langs) {
        const u = await searchVideo(
          q,
          key,
          pick,
          l,
          deadline
        );

        if (u) {
          out.video = u;
          return out;
        }
      }
    }
  }

  const type =
    style === "anime"
      ? "illustration"
      : "photo";

  for (const q of chainFor(
    style === "anime" ? "anime" : "photo",
    keyword,
    theme,
    strict
  )) {
    for (const l of langs) {
      const u = await searchImage(
        q,
        key,
        type,
        pick,
        l,
        deadline
      );

      if (u) {
        out.img = u;
        return out;
      }
    }
  }

  return out;
}

async function addVisuals(scenes, style, theme) {
  const key = (
    process.env.PIXABAY_API_KEY || ""
  ).trim();

  const deadline = Date.now() + 18000;

  await Promise.all(
    scenes.map(async (s) => {
      const o = await visualFor(
        s.keyword,
        theme,
        style,
        key,
        0,
        "en",
        deadline,
        false
      );

      s.img = o.img;
      s.video = o.video;
    })
  );

  // Évite les visuels identiques.

  const seen = new Set();

  for (const s of scenes) {
    let id = s.video || s.img;

    for (
      let k = 1;
      id && seen.has(id) && k <= 3;
      k++
    ) {
      const o = await visualFor(
        s.keyword,
        theme,
        style,
        key,
        k,
        "en",
        deadline,
        false
      );

      if (!(o.video || o.img)) break;

      s.img = o.img;
      s.video = o.video;

      id = s.video || s.img;
    }

    if (id) seen.add(id);
  }

  scenes.forEach((s) => {
    s.img = proxy(s.img);
    s.video = proxy(s.video);
  });
}

// ---------- KEYWORDS ----------

function composeKeyword(theme, kw) {
  const t1 = words(theme, 1).toLowerCase();

  const k = words(kw, 2).toLowerCase();

  if (!k) {
    return (
      words(theme, 2).toLowerCase() ||
      "abstract background"
    );
  }

  return (
    t1 && !k.split(" ").includes(t1)
      ? t1 + " " + k
      : k
  );
}

// ---------- CUSTOM SCRIPT ----------

const MAX_CHARS = 380;

function hardSplit(s, max) {
  const out = [];

  let cur = "";

  s.split(/\s+/).forEach((w) => {
    if (cur && (cur + " " + w).length > max) {
      out.push(cur);
      cur = w;
    } else {
      cur = cur ? cur + " " + w : w;
    }
  });

  if (cur) out.push(cur);

  return out;
}

function splitLong(s, max) {
  if (s.length <= max) return [s];

  const out = [];

  let cur = "";

  s.split(/(?<=[,;:])\s+/).forEach((p) => {
    if (cur && (cur + " " + p).length > max) {
      out.push(cur);
      cur = p;
    } else {
      cur = cur ? cur + " " + p : p;
    }
  });

  if (cur) out.push(cur);

  return out.flatMap((o) =>
    o.length <= max
      ? [o]
      : hardSplit(o, max)
  );
}

function sentences(raw) {
  const text = String(raw)
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/(\d)\.(\d)/g, "$1\u0001$2");

  return text
    .split(/\n+/)
    .flatMap(
      (line) =>
        line.match(
          /[^.!?…]+(?:[.!?…]+["»”)]*|$)/g
        ) || []
    )
    .map((s) =>
      s.replace(/\u0001/g, ".").trim()
    )
    .filter(Boolean)
    .flatMap((s) =>
      splitLong(s, MAX_CHARS)
    );
}

function groupScenes(sents, target) {
  const out = [];

  let cur = "";

  sents.forEach((s) => {
    if (
      cur &&
      (cur + " " + s).length > MAX_CHARS
    ) {
      out.push(cur);
      cur = "";
    }

    cur = cur ? cur + " " + s : s;

    if (countWords(cur) >= target) {
      out.push(cur);
      cur = "";
    }
  });

  if (cur) {
    if (
      out.length &&
      countWords(cur) < 5 &&
      (
        out[out.length - 1] + " " + cur
      ).length <= MAX_CHARS
    ) {
      out[out.length - 1] += " " + cur;
    } else {
      out.push(cur);
    }
  }

  return out;
}

function chunkScript(raw, maxScenes = 12) {
  const sents = sentences(raw);

  let target = 14;

  let groups = groupScenes(sents, target);

  while (
    groups.length > maxScenes &&
    target < 600
  ) {
    target += 6;
    groups = groupScenes(sents, target);
  }

  return groups;
}

// ---------- GROQ ----------

async function callGroq(key, prompt, temperature) {
  const r = await fetch(GROQ_URL, {
    method: "POST",

    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + key
    },

    body: JSON.stringify({
      model: GROQ_MODEL,

      messages: [
        {
          role: "user",
          content: prompt
        }
      ],

      response_format: {
        type: "json_object"
      },

      temperature
    })
  });

  return r;
}

// ---------- HANDLE CUSTOM ----------

async function handleCustom(res, b, key, style) {
  const script =
    typeof b.script === "string"
      ? b.script.trim().slice(0, 1800)
      : "";

  if (script.length < 20) {
    return res.status(400).json({
      error: "Colle ton script (20 caractères minimum)."
    });
  }

  const title = String(
    b.topic || b.title || ""
  ).trim().slice(0, 120);

  const parts = chunkScript(script);

  const numbered = parts
    .map((p, i) => (i + 1) + ". " + p)
    .join("\n");

  const styleHint =
    style === "anime"
      ? "Les visuels seront des illustrations de style anime : pense à des décors et ambiances dessinés."
      : style === "video"
        ? "Les visuels seront de courtes vidéos : pense à des scènes avec du mouvement."
        : "Les visuels seront des photos réelles.";

  const topicRule = title
    ? `Sujet principal : "${title}". TOUS les mots-clés doivent rester dans l'univers visuel de ce sujet : n'écris jamais un mot-clé isolé qui s'en éloigne.`
    : "Déduis du script l'univers visuel principal (\"theme\") et garde tous les mots-clés dans cet univers.";

  const prompt =
`Tu reçois le script d'une vidéo courte, déjà découpé en ${parts.length} parties numérotées.
NE MODIFIE PAS le texte : tu ne le réécris pas, tu ne le traduis pas.
${topicRule}
${styleHint}
Donne :
- "theme" : 1 ou 2 mots EN ANGLAIS décrivant l'univers visuel du sujet principal
- pour chaque partie : "screen" (titre court de 3 à 5 mots à afficher à l'écran, dans la langue du script, pas une consigne de tournage) et "keyword" (1 ou 2 mots simples EN ANGLAIS décrivant un visuel concret de cette partie, cohérent avec le thème)
- "hook" (une phrase d'accroche reprise du script), "caption" (légende prête à poster, uniquement avec des idées présentes dans le script), "hashtags" (5 hashtags)
Parties :
${numbered}

Réponds UNIQUEMENT en JSON valide :
{"theme":"...","hook":"...","scenes":[{"screen":"...","keyword":"..."}],"caption":"...","hashtags":["...","...","...","...","..."]}
Le tableau "scenes" contient exactement ${parts.length} éléments, dans le même ordre que les parties.`;

  let parsed = {};

  try {
    const r = await callGroq(
      key,
      prompt,
      0.3
    );

    if (r.ok) {
      const data = await r.json();

      const raw =
        data &&
        data.choices &&
        data.choices[0] &&
        data.choices[0].message &&
        data.choices[0].message.content;

      parsed = raw ? JSON.parse(raw) : {};
    }

  } catch (e) {
    parsed = {};
  }

  const ai = Array.isArray(parsed.scenes)
    ? parsed.scenes
    : [];

  const theme = words(
    parsed.theme,
    2
  ).toLowerCase();

  const fallbackKw =
    words(title, 3) ||
    "abstract background";

  const scenes = parts.map((p, i) => ({
    screen:
      words(
        ai[i] && ai[i].screen,
        5
      ).slice(0, 40) ||
      words(p, 4),

    keyword:
      ai[i] && ai[i].keyword
        ? composeKeyword(theme, ai[i].keyword)
        : fallbackKw,

    voice: p,

    img: "",
    video: ""
  }));

  await addVisuals(
    scenes,
    style,
    theme
  );

  return res.status(200).json({
    hook: String(
      parsed.hook || parts[0]
    ).slice(0, 160),

    scenes,

    caption: String(
      parsed.caption || ""
    ),

    hashtags: (
      Array.isArray(parsed.hashtags)
        ? parsed.hashtags
        : []
    )
      .slice(0, 5)
      .map((h) =>
        String(h).replace(/^#/, "")
      )
  });
}

// ---------- CHANGE VISUAL ----------

async function handleVisual(req, res, b) {
  const ip = (
    req.headers["x-forwarded-for"] ||
    "unknown"
  ).split(",")[0].trim();

  if (!isOwner(req) && !visLimit(ip)) {
    return res.status(429).json({
      error: "Trop de recherches. Réessaie plus tard."
    });
  }

  const key = (
    process.env.PIXABAY_API_KEY || ""
  ).trim();

  if (!key) {
    return res.status(500).json({
      error: "Clé PIXABAY_API_KEY manquante."
    });
  }

  const kw = String(
    b.keyword || ""
  ).trim().slice(0, 60);

  if (kw.length < 2) {
    return res.status(400).json({
      error: "Écris un mot-clé."
    });
  }

  const pick = Math.max(
    0,
    Math.min(
      50,
      parseInt(b.pick, 10) || 0
    )
  );

  const o = await visualFor(
    kw,
    "",
    cleanStyle(b.visualStyle),
    key,
    pick,
    b.lang === "fr" ? "fr" : "en",
    Date.now() + 15000,
    true
  );

  return res.status(200).json({
    img: proxy(o.img),
    video: proxy(o.video),
    keyword: kw
  });
}

// ---------- CLIPSCRIPT PRIME PRO ----------
// Scénario libre / récit vocal

async function handleProVideo(res, b, key) {
  const scenario = String(
    b.scenario || ""
  ).trim().slice(0, 2500);

  if (scenario.length < 12) {
    return res.status(400).json({
      error: "Décris ton scénario (12 caractères minimum)."
    });
  }

  const style = String(
    b.visualStyle || "Anime / Manga"
  ).slice(0, 60);

  const mode =
    b.sourceMode === "voice"
      ? "récit parlé"
      : "scénario libre";

  const prompt = `Tu es un scénariste et directeur artistique pour une vidéo verticale. À partir de ce ${mode}, crée exactement 7 scènes distinctes et cohérentes.
SCÉNARIO : ${scenario}
STYLE VISUEL : ${style}
Pour chaque scène, donne :
- narration : une phrase courte en français qui fait avancer fidèlement le récit ;
- visual_prompt : un prompt descriptif détaillé en ANGLAIS pour générer une illustration, décrivant sujets, décor, lumière, cadrage, ambiance et action. Ne demande aucun texte dans l'image ;
- camera : choisir uniquement parmi "zoom rapide", "secousse d’impact", "travelling", "particules".
Ne modifie pas le sens du scénario, n'ajoute pas de faits essentiels, garde une continuité des personnages et du décor. Pour une scène de confrontation fictive, reste dans une représentation cinématographique non graphique.
Réponds uniquement en JSON valide : {"scenes":[{"narration":"...","visual_prompt":"...","camera":"..."}]} avec exactement 7 scènes.`;

  try {
    const r = await callGroq(
      key,
      prompt,
      0.65
    );

    if (!r.ok) {
      return res.status(502).json({
        error: "Le scénariste IA est indisponible."
      });
    }

    const data = await r.json();

    const raw =
      data?.choices?.[0]?.message?.content;

    const parsed = raw
      ? JSON.parse(raw)
      : {};

    if (
      !Array.isArray(parsed.scenes) ||
      parsed.scenes.length < 6
    ) {
      throw new Error("scenes");
    }

    const scenes = parsed.scenes
      .slice(0, 8)
      .map((s) => ({
        narration: String(
          s.narration || ""
        ).slice(0, 320),

        visual_prompt: String(
          s.visual_prompt ||
          (scenario + ", " + style)
        ).slice(0, 1400),

        camera: [
          "zoom rapide",
          "secousse d’impact",
          "travelling",
          "particules"
        ].includes(s.camera)
          ? s.camera
          : "travelling",

        seed: crypto.randomInt(
          1,
          2147483647
        ),

        img: ""
      }));

    return res.status(200).json({
      scenes,
      style,
      mode
    });

  } catch (_) {
    return res.status(502).json({
      error: "Impossible de structurer le scénario. Réessaie avec une description plus claire."
    });
  }
}

// ---------- MAIN HANDLER ----------

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  const b = req.body || {};

  // Recherche d'un autre visuel.

  if (b.mode === "visual") {
    return handleVisual(req, res, b);
  }

  // Génération vidéo PRO.

  if (b.mode === "pro_video") {
    const proKey = (
      process.env.GROQ_API_KEY || ""
    ).trim();

    if (!proKey) {
      return res.status(500).json({
        error: "Clé GROQ_API_KEY manquante."
      });
    }

    return handleProVideo(
      res,
      b,
      proKey
    );
  }

  // Limitation des requêtes.

  const ip = (
    req.headers["x-forwarded-for"] ||
    "unknown"
  ).split(",")[0].trim();

  if (!isOwner(req) && !genLimit(ip)) {
    return res.status(429).json({
      error: "Trop de requêtes. Réessaie dans 1 heure."
    });
  }

  const key = (
    process.env.GROQ_API_KEY || ""
  ).trim();

  if (!key) {
    return res.status(500).json({
      error: "Clé GROQ_API_KEY manquante."
    });
  }

  // ---------- MONTAGE IA ----------

  if (b.mode === "montage") {
    const subject = String(
      b.subject || ""
    ).slice(0, 300);

    const count = Math.min(
      12,
      Math.max(
        3,
        Math.round(
          (Number(b.duration) || 30) / 4
        )
      )
    );

    const r = await fetch(
      GROQ_URL,
      {
        method: "POST",

        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + key
        },

        body: JSON.stringify({
          model: GROQ_MODEL,
          temperature: 0.6,

          response_format: {
            type: "json_object"
          },

          messages: [
            {
              role: "user",

              content:
                `Plan de montage pour une vidéo verticale sur : "${subject}". Réponds en JSON {"items":[{"word":"1 ou 2 mots forts","icon":"un emoji","note":"encart de 5 mots maximum"}]} avec exactement ${count} éléments, en français, sans rien inventer (pas de chiffres, prix ni promesses).`
            }
          ]
        })
      }
    );

    if (!r.ok) {
      return res.status(502).json({
        error: "Plan de montage indisponible."
      });
    }

    try {
      const d = await r.json();

      return res.status(200).json({
        items: JSON.parse(
          d.choices[0].message.content
        ).items.slice(0, count)
      });

    } catch (e) {
      return res.status(502).json({
        error: "Plan de montage illisible, réessaie."
      });
    }
  }

  // ---------- CUSTOM SCRIPT ----------

  const style = cleanStyle(
    b.visualStyle
  );

  if (b.mode === "custom") {
    return handleCustom(
      res,
      b,
      key,
      style
    );
  }

  // ---------- STANDARD GENERATION ----------

  const firstText = Object.values(b).find(
    (v) =>
      typeof v === "string" &&
      v.trim().length > 1
  ) || "";

  const rawSubject =
    b.topic ||
    b.title ||
    b.subject ||
    b.name ||
    b.product ||
    b.query ||
    firstText;

  if (!String(rawSubject).trim()) {
    return res.status(400).json({
      error: "Sujet requis."
    });
  }

  const cleanTitle = String(
    rawSubject
  ).trim().slice(0, 400);

  const rawPoints =
    typeof b.points === "string"
      ? b.points
      : typeof b.notes === "string"
        ? b.notes
        : "";

  const cleanPoints = rawPoints
    .trim()
    .slice(0, 600);

  const duration = Number(b.duration) || 30;

  const count =
    duration <= 30
      ? 4
      : duration >= 60
        ? 8
        : 6;

  const isFr = b.lang !== "en";

  const plat =
    b.platform === "reels"
      ? "Instagram Reels"
      : b.platform === "shorts"
        ? "YouTube Shorts"
        : "TikTok";

  const angle = isFr
    ? "Contenu court, rythmé, pensé pour la rétention."
    : "Short, punchy video built for retention.";

  const pointsText = cleanPoints
    ? isFr
      ? "\nPoints forts réels à utiliser uniquement : " + cleanPoints
      : "\nReal key points to use only: " + cleanPoints
    : "";

  const rules = isFr
    ? "N'invente aucune caractéristique, aucun prix, aucun résultat ni aucune promesse sur le sujet. Reste général si tu manques d'informations."
    : "Do not invent any feature, price, result or promise about the subject. Stay general if information is missing.";

  const styleHint =
    style === "anime"
      ? (
          isFr
            ? "Les visuels seront des illustrations de style anime."
            : "The visuals will be anime-style illustrations."
        )
      : style === "video"
        ? (
            isFr
              ? "Les visuels seront de courtes vidéos avec du mouvement."
              : "The visuals will be short moving video clips."
          )
        : "";

  const prompt = isFr
    ? `Tu es un créateur francophone expert des vidéos courtes (${plat}).
Rédige un script de ${duration} secondes sur : "${cleanTitle}".
Angle : ${angle} Ton : ${b.tone || "direct"}.${pointsText}
${rules} ${styleHint}
Tous les mots-clés visuels doivent rester dans l'univers du sujet.
Réponds UNIQUEMENT en JSON valide avec cette structure exacte :
{
  "theme": "1 ou 2 mots EN ANGLAIS décrivant l'univers visuel du sujet",
  "hook": "phrase d'accroche des 2 premières secondes",
  "scenes": [
    {
      "screen": "TITRE COURT de 3 à 5 mots maximum affiché à l'écran (pas une consigne de tournage)",
      "keyword": "1 ou 2 mots simples EN ANGLAIS décrivant un visuel concret",
      "voice": "texte exact de la voix off en français"
    }
  ],
  "caption": "légende prête à poster sur ${plat}",
  "hashtags": ["tag1", "tag2", "tag3", "tag4", "tag5"]
}
Génère exactement ${count} scènes. Pas de guillemets typographiques. Langage naturel, parlé. Chaque voix fait 1 ou 2 phrases courtes.`
    : `You are a short-form video creator expert (${plat}).
Write a ${duration}-second script on: "${cleanTitle}".
Angle: ${angle} Tone: ${b.tone || "direct"}.${pointsText}
${rules} ${styleHint}
All visual keywords must stay within the universe of the subject.
Reply ONLY with valid JSON using this exact schema:
{
  "theme": "1 or 2 English words describing the visual universe of the subject",
  "hook": "first 2-second opening hook",
  "scenes": [
    {
      "screen": "SHORT TITLE of 3 to 5 words maximum shown on screen (not a filming instruction)",
      "keyword": "1 or 2 simple English words describing a concrete visual",
      "voice": "exact voice-over text in English"
    }
  ],
  "caption": "ready-to-post caption for ${plat}",
  "hashtags": ["tag1", "tag2", "tag3", "tag4", "tag5"]
}
Generate exactly ${count} scenes. Natural spoken language. Each voice line is 1 or 2 short sentences.`;

  try {
    const r = await callGroq(
      key,
      prompt,
      0.7
    );

    if (!r.ok) {
      const errTxt = await r.text();

      return res.status(502).json({
        error:
          "Groq " +
          r.status +
          " : " +
          errTxt.slice(0, 140)
      });
    }

    const data = await r.json();

    const raw =
      data &&
      data.choices &&
      data.choices[0] &&
      data.choices[0].message &&
      data.choices[0].message.content;

    if (!raw) {
      return res.status(502).json({
        error: "Réponse vide."
      });
    }

    const parsed = JSON.parse(raw);

    const list = Array.isArray(parsed.scenes)
      ? parsed.scenes.slice(0, 8)
      : [];

    if (!list.length) {
      return res.status(502).json({
        error: "Script invalide, réessaie."
      });
    }

    const theme = words(
      parsed.theme,
      2
    ).toLowerCase();

    const scenes = list.map((s) => ({
      screen:
        words(s.screen, 5).slice(0, 40) ||
        words(s.voice, 4),

      keyword: composeKeyword(
        theme,
        s.keyword
      ),

      voice: String(
        s.voice || ""
      ).trim().slice(0, 300),

      img: "",
      video: ""
    }));

    await addVisuals(
      scenes,
      style,
      theme
    );

    return res.status(200).json({
      hook: String(
        parsed.hook || ""
      ),

      scenes,

      caption: String(
        parsed.caption || ""
      ),

      hashtags: (
        Array.isArray(parsed.hashtags)
          ? parsed.hashtags
          : []
      )
        .slice(0, 5)
        .map((h) =>
          String(h).replace(/^#/, "")
        )
    });

  } catch (e) {
    return res.status(500).json({
      error: "Erreur réseau."
    });
  }
}
