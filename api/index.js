const express = require("express");
const { addonBuilder, getRouter } = require("stremio-addon-sdk");
const axios = require("axios");

const CINEMETA_BASE = "https://strem.io";
const OPENSUB_BASE = "https://strem.io";
const FLICX_BASE = "https://fli.cx";
const VIDSRC_BASE = "https://vidsrc.xyz";

const GENRES = [
  "Action", "Adventure", "Animation", "Biography",
  "Comedy", "Crime", "Drama", "Horror", "Sci-Fi", "Thriller"
];

const manifest = {
  id: "org.custom.flicx.nuvio.curated",
  version: "3.0.1",
  name: "Flicx Curated (4K + Anime + Thai Sub)",
  description: "หมวดหมู่แนะนำสไตล์ Flicx พร้อมระบบค้นหาและซับไทยสำหรับ Nuvio",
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

// 1. ดึงรายชื่อหนัง/ซีรีส์ และค้นหา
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

// 2. ดึงซับไตเติลภาษาไทยอัตโนมัติ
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

// 3. ดึงสตรีมวิดีโอ
builder.defineStreamHandler(async ({ type, id }) => {
  const streams = [];
  const [imdbId, season, episode] = id.split(":");

  try {
    const tmdbId = await getTmdbId(type, imdbId);
    if (tmdbId) {
      try {
        const { scrapeVidsrc } = await import("@definisi/vidsrc-scraper");
        const result =
          type === "movie"
            ? await scrapeVidsrc(tmdbId, "movie")
            : await scrapeVidsrc(tmdbId, "tv", Number(season), Number(episode));

        if (result && result.stream) {
          streams.push({
            name: "Flicx Direct",
            title: "⚡ Auto HD / 4K (เล่นในแอป + ซับไทยอัตโนมัติ)",
            url: result.stream,
            behaviorHints: {
              notWebReady: false,
              proxyHeaders: {
                request: {
                  Referer: `${VIDSRC_BASE}/`,
                  "User-Agent":
                    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15"
                }
              }
            }
          });
        }
      } catch (e) {
        console.log("Fallback to external:", e.message);
      }
    }

    const flicxUrl =
      type === "movie"
        ? `${FLICX_BASE}/movie/${imdbId}`
        : `${FLICX_BASE}/tv/${imdbId}/${season}/${episode}`;

    const vidsrcUrl =
      type === "movie"
        ? `${VIDSRC_BASE}/embed/movie/${imdbId}`
        : `${VIDSRC_BASE}/embed/tv/${imdbId}/${season}-${episode}`;

    streams.push(
      {
        name: "Flicx Web",
        title: "🎬 เปิดเล่นผ่านเว็บ Flicx โดยตรง",
        externalUrl: flicxUrl
      },
      {
        name: "Flicx Backup",
        title: "🌐 Server 2 (1080p Backup)",
        externalUrl: vidsrcUrl
      }
    );

    return { streams };
  } catch {
    return { streams };
  }
});

const app = express();
const addonInterface = builder.getInterface();

app.get("/", (req, res) => {
  res.send(`
    <div style="font-family: sans-serif; padding: 2rem; text-align: center;">
      <h2>✅ Flicx Curated Addon (v3.0.1) พร้อมใช้งาน</h2>
      <p>คัดลอกลิงก์ด้านล่างไปวางใน <b>Nuvio → Settings → Addons</b>:</p>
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
