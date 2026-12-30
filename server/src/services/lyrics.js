const axios = require('axios');
const { sharedHttpsAgent: lyricsHttpsAgent } = require('./httpAgent');

// Fast in-memory cache for fetched lyrics + negative misses (prevents redundant 9-call waterfalls!)
const lyricsCache = new Map();
const inFlightLyrics = new Map();
const MAX_LYRICS_CACHE = 600;
const NEGATIVE_CACHE_TTL = 1000 * 60 * 15;

const LRCLIB_HEADERS = {
  'User-Agent': 'SpotiFree/2.0 (https://github.com/spotifree)'
};

/**
 * Clean track or artist strings from YouTube/Spotify noise for higher lyrics hit-rate
 */
function cleanText(text = '') {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/\((?:official|video|audio|lyrics|lyric|live|remix|remastered|hd|hq|4k|prod\.?[^\)]*|מתוך[^\)]*|קליפ[^\)]*|ליריקס[^\)]*)\)/gi, '')
    .replace(/\[(?:official|video|audio|lyrics|lyric|live|remix|remastered|hd|hq|4k|prod\.?[^\]]*|מתוך[^\]]*|קליפ[^\]]*|ליריקס[^\]]*)\]/gi, '')
    .replace(/\b(?:feat\.?|ft\.?|featuring|prod\.?\s+by)\b.*/gi, '')
    .replace(/(?:\s+עם\s+|\s+מארח את\s+|\s+מארחת את\s+).*/gi, '')
    .replace(/-\s*(?:official\s*(?:music\s*)?video|official\s*audio|קליפ\s*רשמי|הקליפ\s*הרשמי|מילים|ליריקס).*$/gi, '')
    .replace(/[|\/\/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Generate multiple search query candidates for Hebrew/international tracks
 */
function getSearchCandidates(trackName = '', artistName = '') {
  const candidates = [];
  const seen = new Set();

  const addCandidate = (t, a) => {
    const cleanT = cleanText(t);
    const cleanA = cleanText(a)
      .replace(/\s*-\s*Topic$/i, '')
      .replace(/VEVO$/i, '')
      .replace(/Official$/i, '')
      .trim();

    if (!cleanT) return;
    const key = `${cleanT.toLowerCase()}___${cleanA.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push({ track: cleanT, artist: cleanA });
    }
  };

  const rawTrack = (trackName || '').trim();
  const rawArtist = (artistName || '').trim();

  // If YouTube title contains "Artist - Song" or "Song - Artist", prioritize the separated components
  if (rawTrack.includes(' - ')) {
    const parts = rawTrack.split(' - ').map(s => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const p0 = parts[0];
      const p1 = parts.slice(1).join(' - ');

      // If p0 matches artistName, p1 is the track title!
      if (rawArtist && p0.toLowerCase().includes(rawArtist.toLowerCase())) {
        addCandidate(p1, p0);
        addCandidate(p1, rawArtist);
      } else if (rawArtist && p1.toLowerCase().includes(rawArtist.toLowerCase())) {
        addCandidate(p0, p1);
        addCandidate(p0, rawArtist);
      } else {
        // Try both combinations
        addCandidate(p1, p0);
        addCandidate(p0, p1);
        if (rawArtist) {
          addCandidate(p1, rawArtist);
          addCandidate(p0, rawArtist);
        }
      }
    }
  }

  // Next candidate: cleaned trackName with artistName
  addCandidate(cleanText(rawTrack), cleanText(rawArtist));

  // Stripped parentheses / brackets
  const tNoParens = rawTrack.replace(/\([^)]*\)/g, '').replace(/\[[^\]]*\]/g, '').trim();
  const aNoParens = rawArtist.replace(/\([^)]*\)/g, '').replace(/\[[^\]]*\]/g, '').split(/[,&/]/)[0].trim();
  if (tNoParens && tNoParens !== rawTrack) {
    addCandidate(tNoParens, aNoParens || rawArtist);
  }

  return candidates;
}

/**
 * Parse LRC formatted string into array of { time, text } objects
 * Supports [offset:+/-ms] tag and sub-second precision
 */
function parseLrc(lrcText) {
  if (!lrcText || typeof lrcText !== 'string') return [];

  // Parse optional [offset: +/-ms] tag
  let offsetSec = 0;
  const offsetMatch = lrcText.match(/\[offset:\s*([+-]?\d+)\s*\]/i);
  if (offsetMatch) {
    const parsedMs = parseInt(offsetMatch[1], 10);
    if (!isNaN(parsedMs)) {
      offsetSec = parsedMs / 1000;
    }
  }

  const lines = lrcText.split('\n');
  const synced = [];
  const timeRegex = /\[(\d{2,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;

  for (const line of lines) {
    const matches = [...line.matchAll(timeRegex)];
    if (matches.length === 0) continue;

    const text = line.replace(timeRegex, '').trim();
    if (!text) continue; // Skip lines that have no lyrics (instrumentals/pauses)

    for (const match of matches) {
      const minutes = parseInt(match[1], 10);
      const seconds = parseInt(match[2], 10);
      const msStr = (match[3] || '0').padEnd(3, '0').slice(0, 3);
      const ms = parseInt(msStr, 10);
      const time = Math.max(0, minutes * 60 + seconds + ms / 1000 + offsetSec);

      synced.push({
        time: Math.round(time * 100) / 100,
        text
      });
    }
  }

  // Deduplicate and sort strictly by timestamp
  const seenTimes = new Set();
  const uniqueSynced = [];
  for (const item of synced.sort((a, b) => a.time - b.time)) {
    const key = `${item.time.toFixed(2)}_${item.text}`;
    if (!seenTimes.has(key)) {
      seenTimes.add(key);
      uniqueSynced.push(item);
    }
  }

  return uniqueSynced;
}

/**
 * Format raw LRCLIB record into client response object
 */
function formatLyricsResponse(record, source = 'lrclib') {
  const synced = record.syncedLyrics ? parseLrc(record.syncedLyrics) : [];
  const plain = record.plainLyrics
    ? record.plainLyrics
        .split('\n')
        .map(l => l.trim())
        .filter((l, idx, arr) => l !== '' || (idx > 0 && arr[idx - 1] !== ''))
    : [];

  return {
    trackName: record.trackName || '',
    artistName: record.artistName || '',
    duration: record.duration || 0,
    hasSynced: synced.length > 0,
    synced,
    plain,
    source
  };
}

/**
 * Fallback providers for plain lyrics (lyrics.ovh / lyrist) with AbortController + Hebrew skip
 */
async function fetchFallbackPlainLyrics(candidates) {
  const cand = candidates[0];
  if (!cand || !cand.track) return null;

  const controller = new AbortController();
  const isHebrew = /[\u0590-\u05FF]/.test(cand.track);
  const attempts = [];

  // lyrics.ovh has virtually no Hebrew catalog and frequently stalls to timeout
  if (cand.artist && !isHebrew) {
    attempts.push(
      axios.get(
        `https://api.lyrics.ovh/v1/${encodeURIComponent(cand.artist)}/${encodeURIComponent(cand.track)}`,
        { timeout: 1400, httpsAgent: lyricsHttpsAgent, signal: controller.signal }
      ).then(ovhRes => {
        if (ovhRes.data && ovhRes.data.lyrics && ovhRes.data.lyrics.trim().length > 20) {
          const cleanedPlain = ovhRes.data.lyrics
            .replace(/^Paroles de la chanson.*?\n/i, '')
            .replace(/\r\n/g, '\n')
            .trim();
          return formatLyricsResponse(
            { trackName: cand.track, artistName: cand.artist, plainLyrics: cleanedPlain },
            'lyrics.ovh'
          );
        }
        throw new Error('empty');
      })
    );
  }
  attempts.push(
    axios.get(
      `https://lyrist.vercel.app/api/${encodeURIComponent(cand.track)}/${encodeURIComponent(cand.artist || '')}`,
      { timeout: 1400, httpsAgent: lyricsHttpsAgent, signal: controller.signal }
    ).then(lyristRes => {
      if (lyristRes.data && lyristRes.data.lyrics && lyristRes.data.lyrics.trim().length > 20) {
        return formatLyricsResponse(
          { trackName: lyristRes.data.title || cand.track, artistName: lyristRes.data.artist || cand.artist, plainLyrics: lyristRes.data.lyrics },
          'lyrist'
        );
      }
      throw new Error('empty');
    })
  );

  try {
    const res = await Promise.any(attempts);
    controller.abort();
    return res;
  } catch (e) {
    return null;
  }
}

/**
 * Fetch synced or plain lyrics from LRCLIB (parallel /api/get + /api/search with AbortController + LRU)
 */
async function getLyrics(trackName, artistName, durationSeconds = null) {
  const normTrack = cleanText(trackName || '').toLowerCase() || (trackName || '').toLowerCase().trim();
  const normArtist = cleanText(artistName || '').toLowerCase() || (artistName || '').toLowerCase().trim();
  const cacheKey = `${normTrack}__${normArtist}`;
  const cachedEntry = lyricsCache.get(cacheKey);
  if (cachedEntry) {
    if (!cachedEntry._expiresAt || cachedEntry._expiresAt > Date.now()) {
      // Promote to most-recently-used
      lyricsCache.delete(cacheKey);
      lyricsCache.set(cacheKey, cachedEntry);
      return cachedEntry.data;
    }
    lyricsCache.delete(cacheKey);
  }

  if (inFlightLyrics.has(cacheKey)) {
    return await inFlightLyrics.get(cacheKey);
  }

  const saveCache = (data, isMiss = false) => {
    if (lyricsCache.size >= MAX_LYRICS_CACHE) {
      const firstKey = lyricsCache.keys().next().value;
      lyricsCache.delete(firstKey);
    }
    lyricsCache.set(cacheKey, {
      data,
      _expiresAt: isMiss ? Date.now() + NEGATIVE_CACHE_TTL : 0
    });
  };

  const job = (async () => {
    const candidates = getSearchCandidates(trackName, artistName).slice(0, 2);
    const primaryCand = candidates[0];

    // STEP 1: Fire direct /api/get AND /api/search in parallel (cuts waterfall latency in half!)
    if (primaryCand?.track) {
      const controller = new AbortController();
      const getPromise = axios.get('https://lrclib.net/api/get', {
        params: { track_name: primaryCand.track, artist_name: primaryCand.artist },
        headers: LRCLIB_HEADERS,
        httpsAgent: lyricsHttpsAgent,
        signal: controller.signal,
        timeout: 1800
      }).then(res => {
        if (res.data && (res.data.syncedLyrics || res.data.plainLyrics)) {
          return formatLyricsResponse(res.data, 'lrclib');
        }
        return null;
      }).catch(() => null);

      const searchPromise = axios.get('https://lrclib.net/api/search', {
        params: { q: primaryCand.track },
        headers: LRCLIB_HEADERS,
        httpsAgent: lyricsHttpsAgent,
        signal: controller.signal,
        timeout: 1800
      }).then(searchRes => {
        const results = Array.isArray(searchRes.data) ? searchRes.data : [];
        if (results.length === 0) return null;
        const candTrackLower = primaryCand.track.toLowerCase();
        const candArtistLower = (primaryCand.artist || '').toLowerCase();
        const scored = results
          .filter(r => r.syncedLyrics || r.plainLyrics)
          .map(r => {
            let score = 0;
            if (r.syncedLyrics) score += 100;
            if (r.plainLyrics) score += 25;
            const rTrackLower = (r.trackName || '').toLowerCase();
            if (rTrackLower === candTrackLower) score += 40;
            else if (rTrackLower.includes(candTrackLower) || candTrackLower.includes(rTrackLower)) score += 20;
            const rArtistLower = (r.artistName || '').toLowerCase();
            if (candArtistLower && rArtistLower) {
              if (rArtistLower === candArtistLower) score += 50;
              else if (rArtistLower.includes(candArtistLower) || candArtistLower.includes(rArtistLower)) score += 30;
            }
            if (durationSeconds && r.duration) {
              const diff = Math.abs(r.duration - durationSeconds);
              if (diff <= 5) score += 30;
              else if (diff <= 15) score += 15;
            }
            return { record: r, score };
          })
          .sort((a, b) => b.score - a.score);
        if (scored.length > 0 && scored[0].score >= 40) {
          return formatLyricsResponse(scored[0].record, 'lrclib');
        }
        return null;
      }).catch(() => null);

      // Prefer synced result immediately; abort losing request once we have synced lyrics
      const directRes = await getPromise;
      if (directRes?.hasSynced) {
        controller.abort();
        saveCache(directRes, false);
        return directRes;
      }
      const searchRes = await searchPromise;
      if (searchRes?.hasSynced) {
        saveCache(searchRes, false);
        return searchRes;
      }
      const bestPlain = directRes || searchRes;
      if (bestPlain) {
        saveCache(bestPlain, false);
        return bestPlain;
      }
    }

    // STEP 2: Parallel fallback plain lyrics providers (1.4s max)
    try {
      const fallbackResult = await fetchFallbackPlainLyrics(candidates);
      if (fallbackResult) {
        saveCache(fallbackResult, false);
        return fallbackResult;
      }
    } catch (e) {}

    const miss = { hasSynced: false, synced: [], plain: [] };
    saveCache(miss, true);
    return miss;
  })();

  inFlightLyrics.set(cacheKey, job);
  try {
    return await job;
  } finally {
    inFlightLyrics.delete(cacheKey);
  }
}

module.exports = {
  getLyrics,
  cleanText,
  parseLrc,
  getSearchCandidates
};
