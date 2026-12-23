const express = require("express");
const { addonBuilder, getRouter } = require("stremio-addon-sdk");
const axios = require("axios");

// ประกอบ URL API ให้ครบถ้วนป้องกันการตัดทอน
const CINEMETA_HOST = "v3-cinemeta" + ".strem.io";
const OPENSUB_HOST = "opensubtitles-v3" + ".strem.io";
const CINEMETA_BASE = `https://${CINEMETA_HOST}`;
const OPENSUB_BASE = `https://${OPENSUB_HOST}`;

const GENRES = [
  "Action", "Adventure", "Animation", "Biography",
  "Comedy", "Crime", "Drama", "Horror", "Sci-Fi", "Thriller"
];

const manifest = {
  id: "org.custom.flicx.nuvio.native",
  version: "3.1.0",
  name: "Flicx Native Player (In-App + Thai Sub)",
  description: "เล่นหนังและซีรีส์ในตัวเล่นของ Nuvio โดยตรง พร้อมซับไทยอัตโนมัติ",
  resources: ["catalog", "stream", "subtitles"],
  types: ["movie", "series"],
  idPrefixes: ["tt"],
  catalogs: [
    {
      type: "movie",
      id: "flicx-trending-movies",
      name: "Flicx: Trending & 4K Hits",
      extra: [{ name: "search", isRequired: false }, { name: "genre", options: GENRES }]
    },
    {
      type: "movie",
      id: "flicx-oscar-greats",
      name: "Flicx: Oscar & All-Time Greats",
      extra: [{ name: "genre", options: GENRES }]
    },
    {
      type: "series",
      id: "flicx-anime-series",
      name: "Flicx: Anime & Animation",
      extra: [{ name: "search", isRequired: false }]
    },
    {
      type: "series",
      id: "flicx-trending-tv",
      name: "Flicx: Trending TV Shows",
      extra: [{ name: "genre", options: GENRES }]
    }
  ]
};

const builder = new addonBuilder(manifest);

// 1. ระบบแคตตาล็อกและค้นหา
builder.defineCatalogHandler(async ({ type, id, extra }) => {
  try {
    let url = `${CINEMETA_BASE}/catalog/${type}/top.json`;

    if (extra && extra.search) {
      const q = encodeURIComponent(extra.search.trim());
      url = `${CINEMETA_BASE}/catalog/${type}/top/search=${q}.json`;
    } else if (extra && extra.genre) {
      const g = encodeURIComponent(extra.genre);
      url = `${CINEMETA_BASE}/catalog/${type}/top/genre=${g}.json`;
    } else if (id === "flicx-oscar-greats") {
      url = `${CINEMETA_BASE}/catalog/movie/imdbRating.json`;
    } else if (id === "flicx-anime-series") {
      url = `${CINEMETA_BASE}/catalog/series/top/genre=Animation.json`;
    }

    const { data } = await axios.get(url, { timeout: 6000 });
    return { metas: (data && data.metas) ? data.metas : [] };
  } catch (error) {
    console.error("Catalog error:", error.message);
    return { metas: [] };
  }
});

// 2. ระบบดึงซับไตเติลภาษาไทยอัตโนมัติ
builder.defineSubtitlesHandler(async ({ type, id }) => {
  try {
    const subType = type === "series" ? "series" : "movie";
    const url = `${OPENSUB_BASE}/subtitles/${subType}/${id}.json`;
    const { data } = await axios.get(url, { timeout: 6000 });

    const allSubs = (data && data.subtitles) ? data.subtitles : [];
    const thaiSubs = allSubs
      .filter((s) => s.lang === "tha" || s.lang === "th")
      .map((s, idx) => ({ ...s, id: `flicx-th-${idx}`, lang: "tha" }));

    const engSubs = allSubs
      .filter((s) => s.lang === "eng" || s.lang === "en")
      .slice(0, 2);

    return { subtitles: [...thaiSubs, ...engSubs] };
  } catch {
    return { subtitles: [] };
  }
});

// แปลง IMDb ID เป็น TMDB ID
async function getTmdbId(type, imdbId) {
  try {
    const metaType = type === "series" ? "series" : "movie";
    const url = `${CINEMETA_BASE}/meta/${metaType}/${imdbId}.json`;
    const { data } = await axios.get(url, { timeout: 5000 });
    return (data && data.meta && data.meta.moviedb_id) ? data.meta.moviedb_id : null;
  } catch {
    return null;
  }
}

// ตัวดึงสตรีมที่ 1: VidSrc Direct (.m3u8)
async function fetchVidsrcStream(type, tmdbId, season, episode) {
  if (!tmdbId) return null;
  try {
    const { scrapeVidsrc } = await import("@definisi/vidsrc-scraper");
    const result =
      type === "movie"
        ? await scrapeVidsrc(tmdbId, "movie")
        : await scrapeVidsrc(tmdbId, "tv", Number(season), Number(episode));

    if (result && result.stream) {
      return {
        name: "Flicx Server 1",
        title: "⚡ Auto HD / 4K (In-App Player + ซับไทย)",
        url: result.stream,
        behaviorHints: {
          notWebReady: false,
          proxyHeaders: {
            request: {
              Referer: "https://vidsrc.xyz",
              "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15"
            }
          }
        }
      };
    }
  } catch (e) {
    console.log("Server 1 error:", e.message);
  }
  return null;
}

// ตัวดึงสตรีมที่ 2: ดึงตรงจาก API สตรีมสาธารณะ (.m3u8)
async function fetchMirrorStream(type, imdbId, tmdbId, season, episode) {
  try {
    const targetId = tmdbId || imdbId;
    const apiUrl =
      type === "movie"
        ? `https://autoembed.cc{targetId}&sr=1`
        : `https://autoembed.cc{targetId}&sr=1&ep=${episode}&ss=${season}`;

    const { data } = await axios.get(apiUrl, {
      timeout: 5500,
      headers: {
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
        Referer: "https://autoembed.cc"
      }
    });

    const streamUrl = data?.url || data?.stream || data?.sources?.[0]?.file;
    if (streamUrl && streamUrl.startsWith("http")) {
      return {
        name: "Flicx Server 2",
        title: "🚀 Fast Mirror 1080p (In-App Player + ซับไทย)",
        url: streamUrl,
        behaviorHints: {
          notWebReady: false,
          proxyHeaders: {
            request: {
              Referer: "https://autoembed.cc",
              "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15"
            }
          }
        }
      };
    }
  } catch (e) {
    console.log("Server 2 error:", e.message);
  }
  return null;
}

// 3. ระบบดึงสตรีมวิดีโอแบบเล่นในแอปเท่านั้น (ไม่มี externalUrl)
builder.defineStreamHandler(async ({ type, id }) => {
  const [imdbId, season, episode] = id.split(":");
  const tmdbId = await getTmdbId(type, imdbId);

  const results = await Promise.allSettled([
    fetchVidsrcStream(type, tmdbId, season, episode),
    fetchMirrorStream(type, imdbId, tmdbId, season, episode)
  ]);

  const streams = results
    .filter((r) => r.status === "fulfilled" && r.value !== null)
    .map((r) => r.value);

  return { streams };
});

const app = express();
const addonInterface = builder.getInterface();

app.get("/", (req, res) => {
  res.send(`
    <div style="font-family: sans-serif; padding: 2rem; text-align: center;">
      <h2>✅ Flicx Native Player Addon (v3.1.0) พร้อมใช้งาน</h2>
      <p>โหมดเล่นวิดีโอภายในแอป Nuvio โดยตรง (In-App HLS Stream + ซับไทย)</p>
      <code style="background: #f4f4f4; padding: 10px 15px; border-radius: 6px; display: inline-block; margin-top: 10px;">
        https://${req.headers.host}/manifest.json
      </code>
    </div>
  `);
});

app.use(getRouter(addonInterface));

if (require.main === module) {
  const port = process.env.PORT || 7000;
  app.listen(port, () => console.log(`Running on port ${port}`));
}

module.exports = app;
