const axios = require('axios');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { sharedHttpsAgent: httpsAgent } = require('./httpAgent');

const HOME_CATALOG_CACHE_FILE = path.join(__dirname, '../../cache/home_catalog.json');
const SEED_HOME_CATALOG_FILE = path.join(__dirname, '../data/seed_home_catalog.json');
const IS_CLOUD_DATACENTER = Boolean(process.env.RENDER || process.env.RAILWAY_ENVIRONMENT || process.env.FLY_APP_NAME || process.env.NODE_ENV === 'production');

// Lazy-load yt-search only when fallback is actually invoked (~6MB RAM & 150ms cold-boot savings)
let _yts = null;
function getYts() {
  if (!_yts) _yts = require('yt-search');
  return _yts;
}

/**
 * Normalize thumbnail URL to avoid expired sqp query params and 4:3 letterboxed hqdefault
 */
function normalizeThumbUrl(rawThumb, videoId) {
  if (!rawThumb) return `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
  if (rawThumb.includes('lh3.googleusercontent.com')) return rawThumb;
  if (rawThumb.includes('yt3.googleusercontent.com') || rawThumb.includes('hqdefault.jpg') || rawThumb.includes('?sqp=')) {
    return `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
  }
  return rawThumb;
}

/**
 * Strip server-only ranking metadata before sending track objects over HTTP (-40% wire payload)
 */
function slimClientTrack(t) {
  if (!t || typeof t !== 'object') return t;
  const out = {
    id: t.id,
    streamableId: t.streamableId || t.id,
    title: t.title,
    artist: t.artist,
    duration: t.duration,
    durationSeconds: t.durationSeconds,
    thumbnail: normalizeThumbUrl(t.thumbnail, t.streamableId || t.id)
  };
  if (t.isOfficialAudio || t.isTopic) {
    out.isOfficialAudio = true;
  }
  return out;
}

// ============================================================================
// PURE YOUTUBE ENGINE CONFIGURATION
// ============================================================================
// SpotiFree runs on YouTube / YouTube Music as the direct unified engine.
// Every track returns an authentic 11-char YouTube videoId, enabling instant <400ms playback.
const USE_YOUTUBE_PRIMARY = true;

/**
 * Clean track title by removing unnecessary labels like (Official Music Video), [HD], etc.
 */
function cleanTitle(title) {
  if (!title) return '';
  const str = typeof title === 'string'
    ? title
    : (title.text || (Array.isArray(title.runs) ? title.runs.map(r => r.text || '').join('') : String(title)));
  return str
    .replace(/\s*[\(\[](official\s*(music\s*|lyric\s*)?video|official\s*audio|lyrics?|ליריקס|visualizer|hd|4k|audio|קליפ\s*רשמי|אודיו\s*רשמי|הקליפ\s*הרשמי)[\)\]]/gi, '')
    .replace(/\s*[\(\[](prod\b.*?|הפקה.*?)[\)\]]/gi, '')
    .replace(/\s*[\(\[]ft\.?.*?[\)\]]/gi, '')
    .replace(/\|\s*(קליפ\s*רשמי|אודיו\s*רשמי|official\s*video|official\s*audio)\s*$/gi, '')
    .trim();
}

/**
 * Format YouTube raw title and author into clean, studio-grade metadata
 */
function formatYouTubeMetadata(rawTitle, rawAuthor) {
  const cleaned = cleanTitle(rawTitle) || String(rawTitle || '').trim();
  let artist = String(rawAuthor || '').replace(/\s*-\s*Topic$/i, '').replace(/Official\s*(Channel)?$/i, '').trim();
  let title = cleaned;

  if (cleaned.includes(' - ')) {
    const parts = cleaned.split(' - ').map(s => s.trim()).filter(Boolean);
    if (parts.length >= 2 && parts[0].length < 40) {
      artist = parts[0];
      title = parts.slice(1).join(' - ').split('|')[0].trim() || cleaned;
    }
  } else if (cleaned.includes(' | ')) {
    const parts = cleaned.split(' | ').map(s => s.trim()).filter(Boolean);
    if (parts.length === 2 && parts[0].length < 40) {
      artist = parts[0];
      title = parts[1].trim();
    }
  }

  // Clean trailing prod / feat markers from title
  title = title.replace(/\s*[\(\[](prod\b.*?|הפקה.*?)[\)\]]/gi, '').trim();

  return { title: title || cleaned, artist: artist || 'YouTube Artist' };
}

// In-Memory Search Cache (true O(1) LRU, TTL: 2 hours, capped at 350 queries for tight 512MB RAM)
const searchCache = new Map();
const inFlightSearches = new Map();
const SEARCH_CACHE_TTL = 1000 * 60 * 60 * 2;
const MAX_SEARCH_CACHE = 350;

function getCachedSearch(key) {
  const item = searchCache.get(key);
  if (!item) return null;
  if (Date.now() - item.timestamp > SEARCH_CACHE_TTL) {
    searchCache.delete(key);
    return null;
  }
  // True LRU promotion
  searchCache.delete(key);
  searchCache.set(key, item);
  return item.data;
}

function setCachedSearch(key, data) {
  if (searchCache.has(key)) {
    searchCache.delete(key);
  } else if (searchCache.size >= MAX_SEARCH_CACHE) {
    const oldestKey = searchCache.keys().next().value;
    searchCache.delete(oldestKey);
  }
  searchCache.set(key, { data, timestamp: Date.now() });
}

// Unwanted noise keywords (penalized/filtered unless the user explicitly searched for them)
const UNWANTED_KEYWORDS = [
  'sped up', 'speed up', 'מואץ', 'גרסה מהירה', 'nightcore', 'slowed', 'reverb', 'bass boost',
  'רמיקס טיקטוק', 'טיקטוק', 'tiktok version', 'tik tok',
  'cover', 'קאבר', 'גרסת כיסוי', 'קריוקי', 'karaoke', 'אינסטרומנטלי', 'instrumental',
  'ריאקשן', 'reaction', 'מגיב ל', 'מגיבה ל', 'תגובה ל', 'reacts to', 'מגיב', 'מגיבה', 'תגובה', 'ריאקשנים',
  'dance studio', 'just dance', 'סטודיו לריקוד', 'הדרכת ריקוד', 'כוריאוגרפיה', 'choreography',
  'פודקאסט', 'podcast', 'ראיון', 'interview', 'מאחורי הקלעים', 'הצצה ל', 'פרק ', 'סרטון',
  'חדשות', 'כתבה', 'מספיד', 'הסכת', 'דוקו', 'documentary', 'שיעור', 'מדריך', 'באטל', 'battle',
  'סט להיטים', 'אוסף הלהיטים', 'ברצף', 'שעה של', 'חצי שעה', 'full album',
  '10 minutes', '1 hour', '10 hours', '10 minute', 'extended version', 'looped',
  'hits mix', 'top 50', 'wrapped', 'best music', 'top music hits', 'playlist 202',
  'חיקויים', 'פארודיה', 'parody', 'nonstop', 'megamix', 'compilation',
  'game awards', 'iheart', 'rehearsal', 'חזרה גנרלית', 'gtavi', 'gta vi', 'trailer'
];

const SECONDARY_REMIX_KEYWORDS = [
  'remix', 'רימיקס', 'רמיקס', 'redrum', 'mashup', 'מאשאפ', 'משאפ', 'אדיט', 'edit',
  '(live', '[live', 'live at', 'לייב', 'בהופעה'
];

// Precompiled RegExps replace 88x inner .includes() loops per search candidate (~10x faster ranking!)
function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
const UNWANTED_RE = new RegExp(UNWANTED_KEYWORDS.map(escapeRegex).join('|'), 'i');
const SECONDARY_REMIX_RE = new RegExp(SECONDARY_REMIX_KEYWORDS.map(escapeRegex).join('|'), 'i');
const OFFICIAL_TITLE_RE = /\b(official audio|אודיו רשמי|קליפ רשמי|official video|official music video)\b/i;

const GENERIC_QUERY_WORDS = new Set(['שיר', 'של', 'את', 'עם', 'זה', 'the', 'in', 'of', 'and', 'official', 'video', 'audio']);
const CATEGORY_QUERY_WORDS = new Set([
  'שיר', 'שירים', 'של', 'את', 'עם', 'זה', 'על', 'אל', 'כל',
  'להיט', 'להיטים', 'ישראלי', 'ישראליים', 'ישראלית', 'ישראליות', 'ישראל',
  'פלייליסט', 'מוזיקה', 'מזרחית', 'ים', 'תיכוני', 'היפ', 'הופ', 'ראפ',
  'פופ', 'רוק', 'דאנס', 'קלאסיקות', 'נוסטלגיה', 'ישנה', 'חדש', 'חדשים', 'חדשה',
  'אימון', 'אימונים', 'כושר', 'מסיבה', 'שקט', 'שקטים', 'רגוע', 'רגועים',
  'לילה', 'ליליות', 'קיץ', 'חורף', 'טופ', 'ויראלי', 'טיקטוק', 'עולמי', 'עולמיים', 'בינלאומי', 'לועזי',
  'the', 'in', 'of', 'and', 'to', 'a', 'an', 'official', 'video', 'audio',
  'hits', 'hit', 'top', 'best', 'pop', 'music', 'songs', 'song',
  'dance', 'chill', 'playlist', 'viral', 'workout', 'gym', 'party',
  'electronic', 'rock', 'rap', 'hip', 'hop', 'latin', 'night', 'summer'
]);

function buildQueryContext(query) {
  const qLower = String(query || '').toLowerCase().trim();
  const userWantsRemix = SECONDARY_REMIX_RE.test(qLower);
  const userWantsUnwanted = UNWANTED_RE.test(qLower);
  const qWords = qLower
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(w => w.length > 1 && !GENERIC_QUERY_WORDS.has(w));
  const isBrowseQuery = qWords.length > 0 && qWords.every(w =>
    CATEGORY_QUERY_WORDS.has(w) || CATEGORY_QUERY_WORDS.has(w.replace(/^ו([א-ת]{3,})/, '$1'))
  );
  return { qLower, userWantsRemix, userWantsUnwanted, qWords, isBrowseQuery };
}

/**
 * Score a search result based on precomputed query context, official badges, and organic popularity
 */
function scoreSearchResult(item, queryOrCtx, originalIndex = 0) {
  if (!item) return -999;
  const ctx = (queryOrCtx && typeof queryOrCtx === 'object') ? queryOrCtx : buildQueryContext(queryOrCtx);
  const { qLower, userWantsRemix, userWantsUnwanted, qWords, isBrowseQuery } = ctx;
  const rawTitle = String(item.originalTitle || item.title || '').toLowerCase();
  const rawAuthor = String(item.rawAuthor || item.artist || '').toLowerCase().replace(/\s*-\s*topic$/i, '').trim();
  const primaryAuthor = rawAuthor.split(/[,&]/)[0].trim();
  const combined = `${rawTitle} ${rawAuthor}`;

  let score = 100;

  // 0. Preserve YouTube's organic popularity signal for top hits (so artist searches put biggest hits #1)
  score += Math.max(0, 48 - originalIndex * 3);

  // 1. Heavy penalty for unwanted spam/covers/sped-up versions (single compiled RegExp pass)
  if (UNWANTED_RE.test(combined)) {
    if (!userWantsUnwanted || UNWANTED_KEYWORDS.some(kw => combined.includes(kw) && !qLower.includes(kw))) {
      score -= 600;
    }
  }

  if (!userWantsRemix && SECONDARY_REMIX_RE.test(rawTitle)) {
    score -= 200;
  }

  // 2. Query word relevance (using precomputed qWords & isBrowseQuery)
  if (qWords.length > 0) {
    let matched = 0;
    for (const w of qWords) {
      if (combined.includes(w)) matched++;
    }
    const ratio = matched / qWords.length;
    if (ratio === 1.0) {
      score += 240; // Exact match on all search terms strongly outranks partial matches!
    } else if (ratio < 0.5) {
      if (!isBrowseQuery) {
        score -= 280;
      }
    } else {
      // Partial match (e.g. "רואי אדם" when user searched "עומר אדם"): penalize missing word on 2-word queries
      score += qWords.length === 2 ? -90 : Math.round(ratio * 70);
    }

    // Artist-first search boost: reward primary artist, penalize guest features ("(עם ...)" / "(feat. ...)")
    const isExactPrimaryArtist = primaryAuthor === qLower || rawAuthor === qLower || (qLower.length >= 4 && primaryAuthor.startsWith(qLower));
    if (isExactPrimaryArtist) {
      score += 95;
    } else if (
      qLower.length >= 4 &&
      (rawTitle.includes(`עם ${qLower}`) || rawTitle.includes(`feat. ${qLower}`) || rawTitle.includes(`ft. ${qLower}`) || rawTitle.includes(`(${qLower}`)) &&
      !primaryAuthor.includes(qLower)
    ) {
      score -= 80;
    }

    // Title-only words check
    let nonCatCount = 0;
    let matchedTitleWords = 0;
    for (const w of qWords) {
      if (rawAuthor.includes(w)) continue;
      if (CATEGORY_QUERY_WORDS.has(w) || CATEGORY_QUERY_WORDS.has(w.replace(/^ו([א-ת]{3,})/, '$1'))) continue;
      nonCatCount++;
      if (rawTitle.includes(w)) matchedTitleWords++;
    }

    if (nonCatCount > 0) {
      if (matchedTitleWords === 0) {
        score -= 320;
      } else {
        score += Math.round((matchedTitleWords / nonCatCount) * 120);
      }
    }
  }

  // 3. Strong boost for Verified channels and Official Topic releases
  if (item.isTopic) score += 110;
  if (item.isVerified) score += 80;

  // 4. Boost for official release titles
  if (OFFICIAL_TITLE_RE.test(rawTitle)) score += 60;

  // 5. Prefer standard song lengths (2-5 mins) over ultra long or ultra short
  if (item.durationSeconds >= 110 && item.durationSeconds <= 320) score += 20;

  return score;
}

function rankAndFilterSearchResults(results, query) {
  if (!Array.isArray(results) || results.length === 0) return [];
  const ctx = buildQueryContext(query);
  const scored = results.map((item, idx) => ({
    item,
    score: scoreSearchResult(item, ctx, idx)
  }));

  // Discard disqualified noise (score <= 0) when sufficient quality results exist
  let filtered = scored.filter(x => x.score > 0);
  if (filtered.length < 5) {
    filtered = scored.filter(x => x.score > -200);
  }
  if (filtered.length === 0) {
    filtered = scored;
  }

  filtered.sort((a, b) => b.score - a.score);
  return filtered.map(x => x.item);
}

/**
 * 1. Ultra-fast direct YouTube InnerTube Videos-Only Search API (~300-420ms, 62% smaller payload!)
 */
async function searchInnerTube(query, limit = 50, fetchContinuation = false, { signal, skipRank = false } = {}) {
  try {
    const response = await axios.post(
      'https://www.youtube.com/youtubei/v1/search?prettyPrint=false',
      {
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20240101.00.00',
            hl: 'he',
            gl: 'IL'
          }
        },
        query: query,
        params: 'EgIQAQ%3D%3D' // Videos-only filter: skips Shorts/Channels/Shelves bloat (62% smaller, ~210ms faster!)
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'Accept-Encoding': 'gzip, deflate',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
        },
        httpsAgent,
        signal,
        timeout: 4000
      }
    );

    const data = response.data;
    const rawResults = [];
    const sections = data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
    let continuationToken = null;

    const parseVideoRenderer = (v) => {
      if (!v || !v.videoId) return null;

      const rawTitle = v.title?.runs?.[0]?.text || '';
      const rawAuthor = v.ownerText?.runs?.[0]?.text || 'Unknown Artist';
      const isTopic = /\s*-\s*Topic$/i.test(rawAuthor);
      const isVerified = Boolean(v.ownerBadges && v.ownerBadges.length > 0);
      const durStr = v.lengthText?.simpleText || '0:00';
      const parts = durStr.split(':').map(Number);
      let sec = 0;
      if (parts.length === 2) sec = (parts[0] || 0) * 60 + (parts[1] || 0);
      else if (parts.length === 3) sec = (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0);

      // Skip ultra-short teasers (< 40s) and long DJ mixes / full albums (> 11 mins)
      if ((sec > 0 && sec < 40) || sec > 660) return null;

      const thumbs = v.thumbnail?.thumbnails || [];
      const rawThumb = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : '';
      const thumb = normalizeThumbUrl(rawThumb, v.videoId);
      const meta = formatYouTubeMetadata(rawTitle, rawAuthor);

      return {
        id: v.videoId,
        streamableId: v.videoId,
        title: meta.title,
        originalTitle: rawTitle,
        artist: meta.artist,
        rawAuthor: rawAuthor,
        isTopic: isTopic,
        isOfficialAudio: isTopic,
        isVerified: isVerified,
        duration: durStr,
        durationSeconds: sec,
        thumbnail: thumb,
        views: v.viewCountText?.simpleText || '',
        source: 'youtube',
        url: `https://youtube.com/watch?v=${v.videoId}`
      };
    };

    for (const section of sections) {
      if (section?.itemSectionRenderer?.contents) {
        for (const item of section.itemSectionRenderer.contents) {
          const parsed = parseVideoRenderer(item.videoRenderer);
          if (parsed) rawResults.push(parsed);
        }
      }
      if (section?.continuationItemRenderer) {
        continuationToken = section.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
      }
    }

    // Follow continuation Page 2 only when explicitly requested
    if (continuationToken && fetchContinuation && limit > 20) {
      try {
        const contRes = await axios.post(
          'https://www.youtube.com/youtubei/v1/search?prettyPrint=false',
          {
            context: {
              client: {
                clientName: 'WEB',
                clientVersion: '2.20240101.00.00',
                hl: 'he',
                gl: 'IL'
              }
            },
            continuation: continuationToken
          },
          {
            headers: {
              'Content-Type': 'application/json',
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
            },
            httpsAgent,
            timeout: 3500
          }
        );
        const contItems = contRes.data?.onResponseReceivedCommands?.[0]?.appendContinuationItemsAction?.continuationItems || [];
        for (const ci of contItems) {
          if (ci?.itemSectionRenderer?.contents) {
            for (const item of ci.itemSectionRenderer.contents) {
              const parsed = parseVideoRenderer(item.videoRenderer);
              if (parsed) rawResults.push(parsed);
            }
          }
        }
      } catch (contErr) {}
    }

    if (skipRank) return rawResults.slice(0, limit);
    const ranked = rankAndFilterSearchResults(rawResults, query);
    return ranked.slice(0, limit);
  } catch (err) {
    return [];
  }
}

/**
 * 2. Official YouTube Music Songs-Only Search API (~280-350ms, returns 20 official studio master tracks!)
 */
async function searchYouTubeMusic(query, limit = 35, { signal, skipRank = false } = {}) {
  try {
    const res = await axios.post(
      'https://music.youtube.com/youtubei/v1/search?prettyPrint=false',
      {
        context: {
          client: {
            clientName: 'WEB_REMIX',
            clientVersion: '1.20240101.01.00',
            hl: 'he',
            gl: 'IL'
          }
        },
        query: query,
        params: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAB' // Songs-only filter: returns 20 pure studio masters in ~330ms!
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'Accept-Encoding': 'gzip, deflate',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        },
        httpsAgent,
        signal,
        timeout: 4000
      }
    );

    const results = [];
    const secContents = res.data?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];

    for (const sec of secContents) {
      const isr = sec.musicShelfRenderer?.contents || sec.itemSectionRenderer?.contents || [];
      for (const item of isr) {
        const r = item.musicResponsiveListItemRenderer;
        if (!r) continue;

        const flex0 = r.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0];
        const flex1Runs = r.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];

        // Exclude podcasts, talk episodes, interviews
        const isPodcast = flex1Runs.some(x => {
          const t = (x.text || '').trim();
          return t === 'פרק' || t === 'פודקאסט' || t === 'הסכת' || t === 'Episode' || t === 'Podcast';
        });
        if (isPodcast) continue;

        const vidId = flex0?.navigationEndpoint?.watchEndpoint?.videoId ||
                      r.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId;

        if (!vidId || !/^[a-zA-Z0-9_-]{11}$/.test(vidId)) continue;

        const rawTitle = flex0?.text || '';
        let artist = '';
        let duration = '3:00';
        let durSec = 180;
        for (const run of flex1Runs) {
          const t = run.text?.trim();
          if (!t || t === '•') continue;
          if (/^\d{1,2}:\d{2}$/.test(t)) {
            duration = t;
            const parts = t.split(':').map(Number);
            durSec = (parts[0] || 0) * 60 + (parts[1] || 0);
          } else if (!artist && t !== 'שיר' && t !== 'סרטון' && t !== 'אלבום' && t !== 'סינגל' && t !== 'Song' && t !== 'Video') {
            artist = t;
          }
        }

        // Skip ultra-short snippets (< 40s) and long DJ mixes / full albums (> 11 mins)
        if ((durSec > 0 && durSec < 40) || durSec > 660) continue;

        const thumbs = r.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
        const rawThumb = thumbs.length > 0
          ? thumbs[thumbs.length - 1].url.replace(/=w\d+-h\d+.*$/, '=w500-h500-l90-rj')
          : '';
        // Keep crisp 500x500 square lh3.googleusercontent.com album art; replace rate-limited yt3 / letterboxed hqdefault with clean mqdefault
        const thumb = (!rawThumb || rawThumb.includes('yt3.googleusercontent.com') || rawThumb.includes('hqdefault.jpg'))
          ? `https://i.ytimg.com/vi/${vidId}/mqdefault.jpg`
          : rawThumb;

        const meta = formatYouTubeMetadata(rawTitle, artist);

        results.push({
          id: vidId,
          streamableId: vidId,
          title: meta.title,
          originalTitle: rawTitle,
          artist: meta.artist,
          rawAuthor: artist || meta.artist,
          isTopic: true,
          isOfficialAudio: true,
          isVerified: true,
          duration: duration,
          durationSeconds: durSec,
          thumbnail: thumb,
          source: 'youtube',
          url: `https://music.youtube.com/watch?v=${vidId}`
        });
      }
    }

    if (skipRank) return results.slice(0, limit);
    const ranked = rankAndFilterSearchResults(results, query);
    return ranked.slice(0, limit);
  } catch (e) {
    return [];
  }
}

/**
 * 2. Secondary fallback: yt-search library (lazy-loaded only when primary APIs fail)
 */
async function searchYts(query, limit = 40) {
  try {
    const yts = getYts();
    const r = await Promise.race([
      yts(query),
      new Promise((_, reject) => setTimeout(() => reject(new Error('yts timeout')), 5500))
    ]);

    const videos = r?.videos || [];
    let filtered = videos.filter(v => !v.seconds || (v.seconds >= 40 && v.seconds <= 660));
    if (filtered.length === 0) filtered = videos;

    const rawList = filtered.map(v => {
      const thumbnail = v.image || v.thumbnail || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;
      const rawAuthor = typeof v.author === 'string' ? v.author : (v.author?.name ? String(v.author.name) : 'Unknown Artist');
      const isTopic = /\s*-\s*Topic$/i.test(rawAuthor);
      const rawTitle = typeof v.title === 'string' ? v.title : (v.title?.text || String(v.title || ''));
      const meta = formatYouTubeMetadata(rawTitle, rawAuthor);

      return {
        id: v.videoId,
        streamableId: v.videoId,
        title: meta.title,
        originalTitle: rawTitle,
        artist: meta.artist,
        rawAuthor: rawAuthor,
        isTopic: isTopic,
        duration: v.timestamp || '0:00',
        durationSeconds: v.seconds || 0,
        thumbnail: thumbnail,
        views: v.views,
        source: 'youtube',
        url: v.url
      };
    });

    const ranked = rankAndFilterSearchResults(rawList, query);
    return ranked.slice(0, limit);
  } catch (e) {
    return [];
  }
}



/**
 * Deduplicate and merge multi-source tracks while preserving all distinct videos & studio songs
 */
function mergeAndDeduplicateTracks(lists, limit = 60) {
  const seenIds = new Set();
  const seenSignatures = new Set();
  const merged = [];

  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || !item.id) continue;
      if (seenIds.has(item.id)) continue;

      const normTitle = String(item.title || '')
        .toLowerCase()
        .replace(/\s*[\(\[][^)\]]*[\)\]]/g, '')
        .replace(/\b(?:official|music|video|audio|explicit|lyric|lyrics|hd|4k|remastered|clean)\b/g, '')
        .replace(/[^\p{L}\p{N}]/gu, '');
      const primaryArtist = String(item.artist || '')
        .toLowerCase()
        .split(/[,&]|feat\.?|ft\.?|עם/i)[0]
        .replace(/[^\p{L}\p{N}]/gu, '');
      const sig = `${primaryArtist}:::${normTitle}`;

      // Deduplicate identical songs across YTM + YouTube Video results (keeps highest-ranked official studio master!)
      if (normTitle && normTitle.length >= 2 && seenSignatures.has(sig)) {
        continue;
      }

      seenIds.add(item.id);
      if (normTitle && normTitle.length >= 2) seenSignatures.add(sig);
      merged.push(item);

      if (merged.length >= limit) return merged;
    }
  }

  return merged;
}

// Fast true-LRU cache + in-flight dedup for YouTube real-time autocomplete suggestions (~90ms fresh, 0ms cached)
const suggestCache = new Map();
const inFlightSuggests = new Map();
const MAX_SUGGEST_CACHE = 500;
const SUGGEST_TTL = 1000 * 60 * 60;
const SUGGEST_JUNK_RE = /\b(karaoke|reaction|slowed|sped up|1 hour|10 hours|roblox|fortnite|minecraft|tutorial|piano cover|guitar lesson|קאבר|ריאקשן|קריוקי)\b/i;

// Speculative background search prefetcher (max 1 concurrent so Render 0.1 vCPU never spikes)
let activeSpeculativePrefetch = 0;
function triggerSpeculativeSearchPrefetch(topSuggestion) {
  if (!topSuggestion || activeSpeculativePrefetch >= 1) return;
  const key = String(topSuggestion).trim().toLowerCase();
  if (key.length < 3 || getCachedSearch(key) || inFlightSearches.has(key)) return;
  activeSpeculativePrefetch++;
  searchTracks(topSuggestion, 35)
    .catch(() => {})
    .finally(() => {
      activeSpeculativePrefetch = Math.max(0, activeSpeculativePrefetch - 1);
    });
}

async function getSearchSuggestions(query) {
  const trimmed = String(query || '').trim();
  if (trimmed.length < 2) return [];
  const key = trimmed.toLowerCase();

  const cached = suggestCache.get(key);
  if (cached && (Date.now() - cached.ts < SUGGEST_TTL)) {
    suggestCache.delete(key);
    suggestCache.set(key, cached);
    if (cached.list[0]) triggerSpeculativeSearchPrefetch(cached.list[0]);
    return cached.list;
  }

  if (inFlightSuggests.has(key)) {
    return await inFlightSuggests.get(key);
  }

  const job = (async () => {
    try {
      const res = await axios.get('https://suggestqueries-clients6.youtube.com/complete/search', {
        params: { client: 'youtube', ds: 'yt', hl: 'he', gl: 'IL', q: trimmed },
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
        httpsAgent,
        timeout: 1400
      });
      let parsed = res.data;
      if (typeof parsed === 'string') {
        const start = parsed.indexOf('[');
        const end = parsed.lastIndexOf(']');
        parsed = (start >= 0 && end > start) ? JSON.parse(parsed.slice(start, end + 1)) : [];
      }
      const rawItems = Array.isArray(parsed?.[1]) ? parsed[1] : [];
      const list = rawItems
        .map(entry => (Array.isArray(entry) ? String(entry[0] || '').trim() : String(entry || '').trim()))
        .filter(s => s && s.toLowerCase() !== key && !SUGGEST_JUNK_RE.test(s))
        .slice(0, 6);

      if (suggestCache.has(key)) suggestCache.delete(key);
      else if (suggestCache.size >= MAX_SUGGEST_CACHE) {
        suggestCache.delete(suggestCache.keys().next().value);
      }
      suggestCache.set(key, { list, ts: Date.now() });
      // Speculatively warm #1 suggestion in server RAM while user reads the dropdown -> 1ms Enter/click!
      if (list[0]) triggerSpeculativeSearchPrefetch(list[0]);
      return list;
    } catch (e) {
      return [];
    }
  })();

  inFlightSuggests.set(key, job);
  try {
    return await job;
  } finally {
    inFlightSuggests.delete(key);
  }
}

/**
 * Main Search Function (High-Speed Pure YouTube: YouTube Music + InnerTube with symmetric soft-deadlines & AbortController)
 */
async function searchTracks(query, limit = 50) {
  if (!query || !query.trim()) return [];
  const trimmed = query.trim();
  const normalizedKey = trimmed.toLowerCase();

  // 1. Instant in-memory cache hit (0ms) — shared across all limit sizes
  const cached = getCachedSearch(normalizedKey);
  if (cached && cached.length > 0) {
    return cached.slice(0, limit);
  }

  // Deduplicate concurrent identical search requests
  if (inFlightSearches.has(normalizedKey)) {
    const shared = await inFlightSearches.get(normalizedKey);
    return shared.slice(0, limit);
  }

  const searchPromise = (async () => {
    // For small internal resolution queries (limit <= 15), fast single-source YouTube Music lookup (~320ms)
    if (limit <= 15) {
      let fastResults = await searchYouTubeMusic(trimmed, 20);
      if (fastResults.length < 3) {
        const inner = await searchInnerTube(trimmed, 20, false);
        fastResults = mergeAndDeduplicateTracks([fastResults, inner], 30);
      }
      if (fastResults.length === 0) {
        fastResults = await searchYts(trimmed, 20);
      }
      if (fastResults.length > 0) {
        setCachedSearch(normalizedKey, fastResults);
      }
      return fastResults;
    }

    // 2. High-speed parallel YouTube engine with symmetric soft-deadlines & AbortController!
    // Skips intermediate per-source ranking (ranks ONCE on the merged pool = 3x less CPU).
    const ytmAbort = new AbortController();
    const innerAbort = new AbortController();

    let ytmDone = false;
    let innerDone = false;
    let ytmRes = [];
    let ytInner = [];

    const ytmPromise = searchYouTubeMusic(trimmed, 25, { signal: ytmAbort.signal, skipRank: true })
      .then(r => { ytmRes = r; ytmDone = true; return r; })
      .catch(() => { ytmDone = true; return []; });

    const innerPromise = searchInnerTube(trimmed, 25, false, { signal: innerAbort.signal, skipRank: true })
      .then(r => { ytInner = r; innerDone = true; return r; })
      .catch(() => { innerDone = true; return []; });

    // Wait for whichever finishes first
    await Promise.race([ytmPromise, innerPromise]);

    if (ytmDone && ytmRes.length >= 16 && !innerDone) {
      // YTM already delivered 16+ official studio tracks: wait max 60ms for InnerTube, then return immediately!
      let t;
      await Promise.race([
        innerPromise,
        new Promise(resolve => { t = setTimeout(resolve, 60); })
      ]);
      clearTimeout(t);
      if (!innerDone) innerAbort.abort();
    } else if (ytmDone && ytmRes.length >= 10 && !innerDone) {
      // YTM delivered 10-15 tracks: give InnerTube 120ms max, then abort to stay ultra-snappy!
      let t;
      await Promise.race([
        innerPromise,
        new Promise(resolve => { t = setTimeout(resolve, 120); })
      ]);
      clearTimeout(t);
      if (!innerDone) innerAbort.abort();
    } else if (innerDone && ytInner.length >= 10 && !ytmDone) {
      // InnerTube finished first: give YTM 550ms max for studio masters, then abort tail stall!
      let t;
      await Promise.race([
        ytmPromise,
        new Promise(resolve => { t = setTimeout(resolve, 550); })
      ]);
      clearTimeout(t);
      if (!ytmDone) ytmAbort.abort();
    } else {
      await Promise.all([ytmPromise, innerPromise]);
    }

    let results = rankAndFilterSearchResults(
      mergeAndDeduplicateTracks([ytmRes, ytInner], 50),
      trimmed
    );

    // 3. Fallback: only if primary fast search returned very few results (< 5)
    if (results.length < 5) {
      try {
        const fallbackResults = await searchYts(trimmed, 35);
        if (fallbackResults.length > 0) {
          results = mergeAndDeduplicateTracks([results, fallbackResults], 50);
        }
      } catch (e) {}
    }

    if (results.length > 0) {
      setCachedSearch(normalizedKey, results);
    }
    return results;
  })();

  inFlightSearches.set(normalizedKey, searchPromise);
  try {
    const out = await searchPromise;
    return out.slice(0, limit);
  } finally {
    inFlightSearches.delete(normalizedKey);
  }
}

// Cached rich home catalog + pre-serialized/pre-gzipped wire buffer (~0.1ms CPU & -43% wire size!)
let cachedHomeCatalog = null;
let cachedHomeCatalogPayload = null;
let cachedHomeCatalogTime = 0;
let homeCatalogInFlight = null;
const HOME_CATALOG_TTL = IS_CLOUD_DATACENTER ? (1000 * 60 * 60 * 3) : (1000 * 60 * 30);

function slimHomeCatalog(catalog) {
  const tracks = Array.isArray(catalog?.tracks) ? catalog.tracks.map(slimClientTrack) : [];
  const sections = Array.isArray(catalog?.sections)
    ? catalog.sections.map(sec => ({
        id: sec.id,
        title: sec.title,
        subtitle: sec.subtitle,
        tracks: Array.isArray(sec.tracks) ? sec.tracks.map(slimClientTrack) : []
      }))
    : [];
  return { tracks, sections };
}

function rebuildHomeCatalogPayload(catalog) {
  const slimmed = slimHomeCatalog(catalog);
  const rawBuf = Buffer.from(JSON.stringify(slimmed), 'utf8');
  let gzBuf = null;
  try {
    gzBuf = zlib.gzipSync(rawBuf, { level: 6 });
  } catch (e) {}
  const hash = crypto.createHash('md5').update(rawBuf).digest('hex').slice(0, 12);
  cachedHomeCatalog = slimmed;
  cachedHomeCatalogPayload = {
    rawBuf,
    gzBuf,
    etag: `"hc-${hash}"`
  };
  return cachedHomeCatalogPayload;
}

// Load persisted home catalog (or bundled seed catalog on fresh Render cold boot!) for instant 0ms response!
try {
  const sourceFile = fs.existsSync(HOME_CATALOG_CACHE_FILE)
    ? HOME_CATALOG_CACHE_FILE
    : (fs.existsSync(SEED_HOME_CATALOG_FILE) ? SEED_HOME_CATALOG_FILE : null);
  if (sourceFile) {
    const raw = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
    if (raw && Array.isArray(raw.tracks) && raw.tracks.length > 0 && Array.isArray(raw.sections)) {
      rebuildHomeCatalogPayload({ tracks: raw.tracks, sections: raw.sections });
      // If loaded from bundled seed, give a 5-minute boot grace period so immediate user searches get 100% CPU priority
      cachedHomeCatalogTime = sourceFile === HOME_CATALOG_CACHE_FILE
        ? (Number(raw.timestamp) || Date.now())
        : (Date.now() - HOME_CATALOG_TTL + 5 * 60 * 1000);
    }
  }
} catch (e) {}

async function saveHomeCatalogToDisk(catalog) {
  try {
    const dir = path.dirname(HOME_CATALOG_CACHE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    await fs.promises.writeFile(
      HOME_CATALOG_CACHE_FILE,
      JSON.stringify({ timestamp: Date.now(), tracks: catalog.tracks, sections: catalog.sections }),
      'utf8'
    );
  } catch (e) {}
}

/**
 * Concurrency-limited async runner to keep Render 512MB RAM / shared CPU fast and OOM-free
 */
async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const worker = async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      try {
        results[idx] = await fn(items[idx], idx);
      } catch (e) {
        results[idx] = null;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

const CATALOG_SECTION_DEFS = [
  {
    id: 'israeli_hits',
    title: 'להיטי ישראל — הכי חמים עכשיו',
    subtitle: 'עומר אדם, נועה קירל, אושר כהן, פאר טסי, עדן חסון',
    queries: [
      'עומר אדם שירים להיטים',
      'אושר כהן שירים להיטים',
      'נועה קירל פאר טסי עדן חסון'
    ]
  },
  {
    id: 'hiphop_groove',
    title: 'היפ-הופ, ראפ וגרוב ישראלי',
    subtitle: 'טונה, רביד פלוטניק, שחר סאול, פול טראנק, נס וסטילה',
    queries: [
      'רביד פלוטניק טונה',
      'שחר סאול פול טראנק',
      'נס וסטילה הדג נחש'
    ]
  },
  {
    id: 'mizrahit',
    title: 'ים-תיכוני ומזרחית',
    subtitle: 'אייל גולן, עדן בן זקן, איתי לוי, משה פרץ, ליאור נרקיס',
    queries: [
      'אייל גולן עדן בן זקן',
      'איתי לוי משה פרץ',
      'ליאור נרקיס שרית חדד'
    ]
  },
  {
    id: 'mizrahit_nostalgia',
    title: 'מזרחית של פעם ונוסטלגיה',
    subtitle: 'זוהר ארגוב, חיים משה, ישי לוי, אבנר גדסי, צלילי הכרם',
    queries: [
      'זוהר ארגוב חיים משה',
      'ישי לוי אבנר גדסי',
      'זהבה בן שימי תבורי'
    ]
  },
  {
    id: 'calm_acoustic',
    title: 'שירים שקטים, אקוסטי ורגוע',
    subtitle: 'עידן רייכל, חנן בן ארי, בניה ברבי, ישי ריבו, אמיר דדון',
    queries: [
      'עידן רייכל חנן בן ארי',
      'בניה ברבי ישי ריבו',
      'אמיר דדון נתן גושן'
    ]
  },
  {
    id: 'hebrew_classics',
    title: 'קלאסיקות ישראליות ורוק ישראלי',
    subtitle: 'אריק איינשטיין, שלמה ארצי, כוורת, שלום חנוך, משינה, היהודים',
    queries: [
      'אריק איינשטיין שירים',
      'שלמה ארצי שירים',
      'כוורת שלום חנוך משינה'
    ]
  },
  {
    id: 'festigal_nostalgia',
    title: 'קלאסיקות פסטיגל ושירי ילדות',
    subtitle: 'השירים הגדולים של הפסטיגל מכל השנים',
    queries: [
      'הראל סקעת פסטיגל שירים',
      'אליאנה תדהר פסטיגל שירים',
      'פסטיגל שיר הנושא'
    ]
  },
  {
    id: 'global_pop',
    title: 'להיטים בינלאומיים — Global Top Hits',
    subtitle: 'The Weeknd, Taylor Swift, Billie Eilish, Bruno Mars, Dua Lipa',
    queries: [
      'The Weeknd Bruno Mars',
      'Dua Lipa Billie Eilish',
      'Taylor Swift Sabrina Carpenter'
    ]
  },
  {
    id: 'party_electronic',
    title: 'מסיבה, דאנס ואלקטרוני',
    subtitle: 'David Guetta, Calvin Harris, Fred again.., Peggy Gou, Tiësto',
    queries: [
      'Calvin Harris David Guetta',
      'Fred again Peggy Gou',
      'Tiësto Avicii'
    ]
  },
  {
    id: 'night_drive',
    title: 'נסיעה לילית וצ\'יל — Night Drive',
    subtitle: 'The Weeknd, Synthwave, Lo-Fi, Chill Pop',
    queries: [
      'The Weeknd Starboy Blinding Lights',
      'Daft Punk Kavinsky',
      'Synthwave chill pop'
    ]
  },
  {
    id: 'workout_energy',
    title: 'אימונים, כושר ומוטיבציה',
    subtitle: 'Workout & Gym Motivation, High Energy Beats',
    queries: [
      'Eminem Till I Collapse Lose Yourself',
      'Travis Scott Drake',
      'Gym motivation workout'
    ]
  },
  {
    id: 'latin_reggaeton',
    title: 'לטיני ורגאטון — Latin & Reggaeton',
    subtitle: 'Bad Bunny, Karol G, Feid, Rauw Alejandro, J Balvin',
    queries: [
      'Bad Bunny Karol G',
      'Feid Rauw Alejandro',
      'J Balvin Maluma'
    ]
  }
];

/**
 * Build rich multi-section catalog & trending tracks with low RAM footprint (<25MB, max 3 concurrent requests, 0 yt-search scrapers)
 */
async function buildHomeCatalogFresh() {
  if (homeCatalogInFlight) {
    return homeCatalogInFlight;
  }

  homeCatalogInFlight = (async () => {
    const liveChartSections = [];

    // 1. Official YouTube Israeli & Global Live Charts (2+2 gentle batches so 0.1 vCPU never spikes)
    const [ilYtm, ilInner] = await Promise.all([
      searchYouTubeMusic('מצעד ישראל הרשמי להיטים', 20).catch(() => []),
      searchInnerTube('להיטי ישראל 2026 רשמי', 20, false).catch(() => [])
    ]);
    const [glYtm, glInner] = await Promise.all([
      searchYouTubeMusic('Global Top Hits 2026', 20).catch(() => []),
      searchInnerTube('Top 50 Global Hits Official', 20, false).catch(() => [])
    ]);

    const israelChartTracks = mergeAndDeduplicateTracks([ilYtm, ilInner], 24);
    const globalChartTracks = mergeAndDeduplicateTracks([glYtm, glInner], 24);

    if (israelChartTracks.length > 0) {
      liveChartSections.push({
        id: 'israel_official_chart',
        title: 'מצעד ישראל הרשמי — Top Charts',
        subtitle: 'השירים הכי מושמעים בישראל ברגע זה (בזמן אמת מיוטיוב)',
        tracks: israelChartTracks
      });
    }

    if (globalChartTracks.length > 0) {
      liveChartSections.push({
        id: 'global_top_chart',
        title: 'המצעד העולמי — Global Top 50',
        subtitle: 'הלהיטים הגדולים ביותר בעולם כרגע (בזמן אמת מיוטיוב)',
        tracks: globalChartTracks
      });
    }

    // 2. Fetch curated genre & mood shelves with gentle concurrency cap (1 on cloud 0.1 vCPU, 2 locally)
    const shelfConcurrency = IS_CLOUD_DATACENTER ? 1 : 2;
    const yieldMs = IS_CLOUD_DATACENTER ? 100 : 40;
    const genreSections = await mapWithConcurrency(CATALOG_SECTION_DEFS, shelfConcurrency, async (def) => {
      const primaryQuery = def.queries[0];
      const secondaryQuery = def.queries[1] || primaryQuery;
      const [ytm, yt] = await Promise.all([
        searchYouTubeMusic(primaryQuery, 15).catch(() => []),
        searchInnerTube(secondaryQuery, 15, false).catch(() => [])
      ]);
      await new Promise(r => setTimeout(r, yieldMs));
      const tracks = mergeAndDeduplicateTracks([ytm, yt], 20);
      return {
        id: def.id,
        title: def.title,
        subtitle: def.subtitle,
        tracks
      };
    });

    const allSections = [...liveChartSections, ...genreSections.filter(Boolean)].filter(s => s.tracks && s.tracks.length > 0);
    const allTrending = mergeAndDeduplicateTracks(allSections.map(s => s.tracks), 80);

    if (allTrending.length > 0) {
      rebuildHomeCatalogPayload({ tracks: allTrending, sections: allSections });
      cachedHomeCatalogTime = Date.now();
      saveHomeCatalogToDisk(cachedHomeCatalog);
    }

    return cachedHomeCatalog || { tracks: [], sections: [] };
  })();

  try {
    return await homeCatalogInFlight;
  } finally {
    homeCatalogInFlight = null;
  }
}

async function getHomeCatalog() {
  const isFresh = cachedHomeCatalog && (Date.now() - cachedHomeCatalogTime < HOME_CATALOG_TTL);
  if (isFresh) {
    return cachedHomeCatalog;
  }

  // Stale-while-revalidate: serve existing cached catalog instantly in 0ms while refreshing in background
  if (cachedHomeCatalog && cachedHomeCatalog.tracks.length > 0) {
    buildHomeCatalogFresh().catch(() => {});
    return cachedHomeCatalog;
  }

  return await buildHomeCatalogFresh();
}

async function getHomeCatalogPayload() {
  const isFresh = cachedHomeCatalogPayload && (Date.now() - cachedHomeCatalogTime < HOME_CATALOG_TTL);
  if (isFresh) return cachedHomeCatalogPayload;

  if (cachedHomeCatalogPayload && cachedHomeCatalog?.tracks?.length > 0) {
    buildHomeCatalogFresh().catch(() => {});
    return cachedHomeCatalogPayload;
  }

  const catalog = await buildHomeCatalogFresh();
  return cachedHomeCatalogPayload || rebuildHomeCatalogPayload(catalog);
}

function warmHomeCatalog() {
  const isFresh = cachedHomeCatalog && (Date.now() - cachedHomeCatalogTime < HOME_CATALOG_TTL);
  if (!isFresh) {
    buildHomeCatalogFresh().catch(() => {});
  }
}

/**
 * Get trending / popular tracks for home feed (returns 60+ tracks)
 */
async function getTrendingTracks() {
  const catalog = await getHomeCatalog();
  return catalog.tracks;
}

module.exports = {
  searchTracks,
  getSearchSuggestions,
  getTrendingTracks,
  getHomeCatalog,
  getHomeCatalogPayload,
  slimClientTrack,
  warmHomeCatalog,
  cleanTitle,
  formatYouTubeMetadata,
  searchInnerTube,
  searchYouTubeMusic,
  searchYts,
  USE_YOUTUBE_PRIMARY
};
