import { isNativeApp } from './nativeAudio';

// High-speed Server Infrastructure
export const DEFAULT_SERVERS = {
  tunnel: '',
  local: 'http://localhost:5050',
  android_termux: 'http://127.0.0.1:5050',
  cloud: 'https://spotifree-h7s8.onrender.com'
};

// Clean up any stale/dead tunnel URLs from previous sessions in localStorage
try {
  const lastHealthy = localStorage.getItem('spotifree_last_healthy_server') || '';
  if (lastHealthy.includes('trycloudflare.com') || lastHealthy.includes('10.') || lastHealthy.includes('192.168.')) {
    localStorage.removeItem('spotifree_last_healthy_server');
  }
  const customSrv = localStorage.getItem('spotifree_server_url') || '';
  if (customSrv.includes('trycloudflare.com') || customSrv.includes('10.') || customSrv.includes('192.168.')) {
    localStorage.removeItem('spotifree_server_url');
  }
} catch (e) {}

let activeServerUrl = null;
let discoveryPromise = null;

/**
 * High-speed parallel server discovery:
 * Locks onto the current origin on web, or fastest live server on native mobile.
 */
export async function discoverActiveServer(force = false) {
  if (activeServerUrl !== null && !force) return activeServerUrl;
  if (discoveryPromise && !force) return discoveryPromise;

  discoveryPromise = (async () => {
    try {
      const custom = localStorage.getItem('spotifree_server_url');
      if (custom) {
        activeServerUrl = custom.replace(/\/+$/, '');
        return activeServerUrl;
      }
    } catch (e) {}

    if (!isNativeApp && typeof window !== 'undefined' && window.location.origin && !window.location.origin.includes('localhost:5173')) {
      activeServerUrl = '';
      return '';
    }

    let cachedServer = null;
    try {
      cachedServer = localStorage.getItem('spotifree_last_healthy_server');
    } catch (e) {}

    const candidates = [
      cachedServer,
      DEFAULT_SERVERS.cloud
    ].filter(Boolean);

    const uniqueCandidates = [...new Set(candidates)];

    const ping = async (srv) => {
      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), 1500);
      try {
        const res = await fetch(`${srv}/health`, { signal: controller.signal });
        clearTimeout(tid);
        if (res.ok) {
          return srv;
        }
      } catch (e) {
        clearTimeout(tid);
      }
      throw new Error(`Ping failed for ${srv}`);
    };

    try {
      const winner = await Promise.any(uniqueCandidates.map(s => ping(s)));
      if (winner) {
        activeServerUrl = winner.replace(/\/+$/, '');
        try { localStorage.setItem('spotifree_last_healthy_server', activeServerUrl); } catch (e) {}
        return activeServerUrl;
      }
    } catch (e) {}

    activeServerUrl = isNativeApp ? DEFAULT_SERVERS.cloud : '';
    return activeServerUrl;
  })();

  try {
    return await discoveryPromise;
  } finally {
    discoveryPromise = null;
  }
}

// Proactively run discovery on startup
discoverActiveServer().catch(() => {});

export function getActiveServerUrl() {
  try {
    const custom = localStorage.getItem('spotifree_server_url');
    if (custom) return custom.replace(/\/+$/, '');
  } catch (e) {}

  if (!isNativeApp && typeof window !== 'undefined' && window.location.origin && !window.location.origin.includes('localhost:5173')) {
    return '';
  }

  if (activeServerUrl !== null) {
    return activeServerUrl;
  }

  try {
    const cached = localStorage.getItem('spotifree_last_healthy_server');
    if (cached) return cached;
  } catch (e) {}

  if (isNativeApp) {
    return DEFAULT_SERVERS.cloud;
  }

  return '';
}

export function setActiveServerUrl(url) {
  try {
    if (!url) {
      localStorage.removeItem('spotifree_server_url');
      activeServerUrl = null;
    } else {
      const clean = url.replace(/\/+$/, '');
      localStorage.setItem('spotifree_server_url', clean);
      activeServerUrl = clean;
    }
  } catch (e) {}
}

export function getApiBase() {
  const base = getActiveServerUrl();
  return base ? `${base}/api` : '/api';
}

/**
 * Fast fetch with automatic failover (never duplicate requests to same server)
 */
async function fetchWithFailover(apiPath, options = {}) {
  const currentBase = getActiveServerUrl();
  const serverCandidates = [];

  if (currentBase !== null && currentBase !== undefined) {
    serverCandidates.push(currentBase);
  }

  // Dev environment fallback
  const pageOrigin = (typeof window !== 'undefined' && window.location?.origin) ? window.location.origin.replace(/\/+$/, '') : '';
  if (pageOrigin.includes('localhost:5173')) {
    serverCandidates.push('http://localhost:5050');
  }

  // Only add cloud fallback when not already targeting the exact same cloud origin
  const alreadyOnCloud = currentBase === DEFAULT_SERVERS.cloud || (currentBase === '' && pageOrigin === DEFAULT_SERVERS.cloud);
  if (!alreadyOnCloud) {
    serverCandidates.push(DEFAULT_SERVERS.cloud);
  }

  const uniqueServers = [...new Set(serverCandidates)];
  if (uniqueServers.length === 0) uniqueServers.push('');

  // 1. Try primary server first with combined caller-abort + 14s timeout (never bypass timeout!)
  const primarySrv = uniqueServers[0];
  const primaryUrl = primarySrv ? `${primarySrv}${apiPath}` : apiPath;
  const primaryController = new AbortController();
  const primaryTimer = setTimeout(() => primaryController.abort(), 14000);
  const onCallerAbort = () => primaryController.abort();
  if (options.signal) {
    if (options.signal.aborted) primaryController.abort();
    else options.signal.addEventListener('abort', onCallerAbort, { once: true });
  }

  try {
    const res = await fetch(primaryUrl, { ...options, signal: primaryController.signal });
    clearTimeout(primaryTimer);
    if (options.signal) options.signal.removeEventListener('abort', onCallerAbort);
    if (res.ok) {
      return res;
    }
    // Never retry client errors (4xx) or rate-limit responses against the same server
    if (res.status >= 400 && res.status < 500 && uniqueServers.length <= 1) {
      return res;
    }
  } catch (primaryErr) {
    clearTimeout(primaryTimer);
    if (options.signal) options.signal.removeEventListener('abort', onCallerAbort);
    // If caller explicitly aborted (e.g. user kept typing in search), stop immediately!
    if (options.signal?.aborted) {
      throw primaryErr;
    }
    // Primary failed or timed out, proceed to failover candidates
  }

  // 2. Fallback candidates
  let fallbackServers = uniqueServers.slice(1);
  if (fallbackServers.length === 0 && !alreadyOnCloud) {
    fallbackServers = [DEFAULT_SERVERS.cloud];
  }

  if (fallbackServers.length === 0) {
    throw new Error('Server unreachable');
  }

  const fallbackPromises = fallbackServers.map(srv => {
    return new Promise(async (resolve, reject) => {
      const fullUrl = srv ? `${srv}${apiPath}` : apiPath;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 16000);
      const combinedSignal = options.signal || controller.signal;

      try {
        const res = await fetch(fullUrl, { ...options, signal: combinedSignal });
        clearTimeout(timeoutId);
        if (res.ok) {
          if (srv && srv !== activeServerUrl) {
            activeServerUrl = srv;
            try { localStorage.setItem('spotifree_last_healthy_server', srv); } catch (e) {}
          }
          resolve(res);
        } else {
          reject(new Error(`Status ${res.status}`));
        }
      } catch (err) {
        clearTimeout(timeoutId);
        reject(err);
      }
    });
  });

  try {
    return await Promise.any(fallbackPromises);
  } catch (err) {
    throw new Error('All servers unreachable');
  }
}

// In-Memory + LocalStorage Client Caches for 0ms repeat/prefetched searches across reloads
const SEARCH_CACHE_STORAGE_KEY = 'spotifree_search_cache_v3';
const SEARCH_CACHE_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
const HOME_CATALOG_STORAGE_KEY = 'spotifree_home_catalog_v2';
const clientSearchCache = new Map();
const inFlightClientSearches = new Map();
const clientResolveCache = new Map();

try {
  if (typeof localStorage !== 'undefined') {
    const saved = JSON.parse(localStorage.getItem(SEARCH_CACHE_STORAGE_KEY) || '{}');
    const now = Date.now();
    if (saved && typeof saved === 'object') {
      for (const [k, v] of Object.entries(saved)) {
        if (v && Array.isArray(v.tracks) && v.tracks.length > 0 && (!v.ts || now - v.ts < SEARCH_CACHE_TTL_MS)) {
          clientSearchCache.set(k, v.tracks);
        }
      }
    }
  }
} catch (e) {}

let persistSearchTimer = null;
function persistSearchCache() {
  if (persistSearchTimer) return;
  persistSearchTimer = setTimeout(() => {
    persistSearchTimer = null;
    try {
      if (typeof localStorage === 'undefined') return;
      const now = Date.now();
      const entries = [...clientSearchCache.entries()]
        .slice(-55)
        .map(([k, tracks]) => [k, { tracks, ts: now }]);
      localStorage.setItem(SEARCH_CACHE_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch (e) {}
  }, 400);
}

/**
 * Notify audio engine immediately if cloud server reports client-yt mode (skips first-click 503!)
 */
function inspectStreamModeHeader(res) {
  try {
    const mode = res?.headers?.get?.('X-Stream-Mode');
    if (mode === 'client-yt') {
      const until = Date.now() + 20 * 60 * 1000;
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem('spotifree_cloud_bot_gate_until', String(until));
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('spotifree:cloud-stream-mode'));
      }
    }
  } catch (e) {}
}

/**
 * Synchronous 0ms search cache check (shared across exact key or any cached larger limit)
 */
export function getCachedSearchSync(query, limit = 35) {
  if (!query || !query.trim()) return null;
  const qNorm = query.trim().toLowerCase();
  const exactKey = `${qNorm}:::${limit}`;
  if (clientSearchCache.has(exactKey)) {
    return clientSearchCache.get(exactKey);
  }
  const anyPrefix = `${qNorm}:::`;
  for (const [k, tracks] of clientSearchCache.entries()) {
    if (k.startsWith(anyPrefix) && tracks.length >= Math.min(limit, 10)) {
      return tracks.slice(0, limit);
    }
  }
  return null;
}

/**
 * Speculative background search prefetch: warms client RAM before user clicks/presses Enter -> 0ms render!
 */
export function prefetchSearch(query, limit = 35) {
  const trimmed = String(query || '').trim();
  if (trimmed.length < 2) return;
  if (getCachedSearchSync(trimmed, limit)) return;
  const key = `${trimmed.toLowerCase()}:::${limit}`;
  if (inFlightClientSearches.has(key)) return;
  searchTracks(trimmed, limit).catch(() => {});
}

/**
 * Synchronous 0ms Home Catalog read from localStorage so the Home screen renders instantaneously on boot
 */
export function getCachedHomeCatalogSync() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(HOME_CATALOG_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.tracks) && parsed.tracks.length > 0) {
      return { tracks: parsed.tracks, sections: Array.isArray(parsed.sections) ? parsed.sections : [] };
    }
  } catch (e) {}
  return null;
}

export function isHomeCatalogCacheFresh(maxAgeMs = 10 * 60 * 1000) {
  try {
    if (typeof localStorage === 'undefined') return false;
    const raw = localStorage.getItem(HOME_CATALOG_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Boolean(parsed && parsed.tracks?.length > 0 && parsed.timestamp && (Date.now() - parsed.timestamp < maxAgeMs));
  } catch (e) {}
  return false;
}

const clientSuggestCache = new Map();

/**
 * Ultra-fast YouTube live autocomplete suggestions (~90ms fresh, 0ms cached)
 */
export async function getSearchSuggestions(query, signal = undefined) {
  const trimmed = String(query || '').trim();
  if (trimmed.length < 2) return [];
  const key = trimmed.toLowerCase();
  if (clientSuggestCache.has(key)) {
    return clientSuggestCache.get(key);
  }
  try {
    const res = await fetchWithFailover(
      `/api/suggest?q=${encodeURIComponent(trimmed)}`,
      signal ? { signal } : {}
    );
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data.suggestions) ? data.suggestions : [];
    if (clientSuggestCache.size > 150) {
      clientSuggestCache.delete(clientSuggestCache.keys().next().value);
    }
    if (list.length > 0) clientSuggestCache.set(key, list);
    return list;
  } catch (e) {
    return [];
  }
}

/**
 * Search tracks with client-side caching, in-flight dedup & instant failover
 */
export async function searchTracks(query, limit = 60, signal = undefined) {
  if (!query || !query.trim()) return [];
  const trimmed = query.trim();
  const cached = getCachedSearchSync(trimmed, limit);
  if (cached) return cached;

  const key = `${trimmed.toLowerCase()}:::${limit}`;
  if (!signal && inFlightClientSearches.has(key)) {
    return await inFlightClientSearches.get(key);
  }

  const job = (async () => {
    const res = await fetchWithFailover(
      `/api/search?q=${encodeURIComponent(trimmed)}&limit=${limit}`,
      signal ? { signal } : {}
    );
    if (!res.ok) throw new Error('חיפוש שירים נכשל');
    const data = await res.json();
    const tracks = data.tracks || [];

    if (clientSearchCache.size > 200) {
      const oldest = clientSearchCache.keys().next().value;
      clientSearchCache.delete(oldest);
    }
    if (tracks.length > 0) {
      clientSearchCache.set(key, tracks);
      persistSearchCache();
    }
    return tracks;
  })();

  if (!signal) {
    inFlightClientSearches.set(key, job);
  }
  try {
    return await job;
  } finally {
    if (!signal) inFlightClientSearches.delete(key);
  }
}

/**
 * Get full home catalog (trending tracks + curated multi-genre sections)
 */
export async function getHomeCatalog() {
  const res = await fetchWithFailover('/api/trending');
  if (!res.ok) throw new Error('Failed to fetch catalog');
  inspectStreamModeHeader(res);
  const data = await res.json();
  const result = {
    tracks: data.tracks || [],
    sections: data.sections || []
  };
  if (result.tracks.length > 0) {
    try {
      localStorage.setItem(HOME_CATALOG_STORAGE_KEY, JSON.stringify({
        timestamp: Date.now(),
        tracks: result.tracks,
        sections: result.sections
      }));
    } catch (e) {}
  }
  return result;
}

/**
 * Get trending tracks
 */
export async function getTrendingTracks() {
  const catalog = await getHomeCatalog();
  return catalog.tracks || [];
}

/**
 * Import playlist from Spotify or YouTube URL (Instant response with Cache-Busting)
 */
export async function importPlaylist(url, forceRefresh = true) {
  const qs = forceRefresh ? `?refresh=true&_cb=${Date.now()}` : '';
  const res = await fetchWithFailover(`/api/import${qs}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-cache',
      'Pragma': 'no-cache'
    },
    body: JSON.stringify({ url, forceRefresh })
  });
  if (!res.ok) {
    let errMsg = 'שגיאה בייבוא הפלייליסט';
    try {
      const err = await res.json();
      errMsg = err.error || errMsg;
    } catch {
      const txt = await res.text();
      if (txt) errMsg = txt;
    }
    throw new Error(errMsg);
  }
  const data = await res.json();
  const playlist = data.playlist;

  // Bust any stale client-side resolved cache entries for the imported tracks
  if (forceRefresh && playlist && Array.isArray(playlist.tracks)) {
    try {
      for (const t of playlist.tracks) {
        const key = `${t.artist || ''}:::${t.title || ''}`.trim().toLowerCase();
        clientResolveCache.delete(key);
        delete persistedResolveCache[key];
      }
      localStorage.setItem(RESOLVED_CACHE_KEY, JSON.stringify(persistedResolveCache));
    } catch (e) {}
  }

  return playlist;
}

/**
 * Get synced lyrics from LRCLIB
 */
export async function getLyrics(track, artist, duration) {
  try {
    const params = new URLSearchParams({
      track,
      artist,
      ...(duration ? { duration } : {})
    });
    const res = await fetchWithFailover(`/api/lyrics?${params.toString()}`);
    if (!res.ok) return { synced: [], plain: [], hasSynced: false };
    return await res.json();
  } catch (e) {
    return { synced: [], plain: [], hasSynced: false };
  }
}

/**
 * Fetch direct audio stream URL with 0ms buffering from nearest CDN edge
 */
export async function fetchDirectStreamUrl(track) {
  if (!track) return null;
  const vid = track.streamableId || track.id;
  if (!vid || vid.startsWith('sp_')) return null;

  try {
    const fallbackQuery = encodeURIComponent(`${track.artist || ''} - ${track.title || ''}`.replace(/^-\s*|\s*-$/g, '').trim());
    const dur = Math.round(Number(track.durationSeconds) || 0);
    const title = encodeURIComponent(track.title || '');
    const artist = encodeURIComponent(track.artist || '');
    const album = encodeURIComponent(track.album || '');
    const res = await fetchWithFailover(`/api/stream/${encodeURIComponent(vid)}?q=${fallbackQuery}&dur=${dur}&title=${title}&artist=${artist}&album=${album}`);
    if (res && res.ok) {
      const data = await res.json();
      if (data.streamUrl && !data.streamUrl.includes('.m3u8')) return data.streamUrl;
    }
  } catch (e) {}

  return null;
}

/**
 * Generate playable audio URL with full studio track metadata
 */
export function getPlayableAudioUrl(track, serverOverride = null) {
  const active = getActiveServerUrl();
  const base = serverOverride !== null ? serverOverride : (active !== null && active !== undefined ? active : DEFAULT_SERVERS.cloud);
  const fallbackQuery = encodeURIComponent(`${track.artist || ''} - ${track.title || ''}`.replace(/^-\s*|\s*-$/g, '').trim());
  const streamableId = encodeURIComponent(track.streamableId || track.id || 'query');
  const dur = Math.round(Number(track.durationSeconds) || 0);
  const title = encodeURIComponent(track.title || '');
  const artist = encodeURIComponent(track.artist || '');
  const album = encodeURIComponent(track.album || '');
  return `${base}/api/stream/pipe/${streamableId}?q=${fallbackQuery}&dur=${dur}&title=${title}&artist=${artist}&album=${album}`;
}

/**
 * Pre-fetch next tracks in background to eliminate buffering latency
 */
export async function prefetchNextTracks(tracks) {
  if (!tracks || tracks.length === 0) return;
  try {
    fetchWithFailover('/api/stream/prefetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tracks: tracks.slice(0, 3) })
    }).catch(() => {});
  } catch {
    // Background prefetch is non-blocking
  }
}

/**
 * Generate dedicated offline download URL with multi-source fallback
 */
export function getOfflineDownloadUrl(track, serverOverride = null) {
  const active = getActiveServerUrl();
  const base = serverOverride !== null ? serverOverride : (active !== null && active !== undefined ? active : DEFAULT_SERVERS.cloud);
  const fallbackQuery = encodeURIComponent(`${track.artist || ''} - ${track.title || ''}`.replace(/^-\s*|\s*-$/g, '').trim());
  const streamableId = encodeURIComponent(track.streamableId || track.id || 'query');
  const dur = Math.round(Number(track.durationSeconds) || 0);
  const title = encodeURIComponent(track.title || '');
  const artist = encodeURIComponent(track.artist || '');
  const album = encodeURIComponent(track.album || '');
  return `${base}/api/offline/download/${streamableId}?q=${fallbackQuery}&dur=${dur}&title=${title}&artist=${artist}&album=${album}`;
}

/**
 * Sniff audio binary magic bytes to determine the true MIME type
 * Ensures mobile WebView / Blink demuxer can decode without MEDIA_ERR_SRC_NOT_SUPPORTED
 */
export async function sniffAudioBlobMime(blob) {
  if (!blob || blob.size < 8) return 'audio/mp4';
  try {
    const slice = await blob.slice(0, 16).arrayBuffer();
    const bytes = new Uint8Array(slice);
    // MP4 / M4A: byte 4..7 is 'ftyp'
    if (bytes.length >= 8 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
      return 'audio/mp4';
    }
    // MP3 with ID3v2 header: 'ID3' (0x49, 0x44, 0x33)
    if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
      return 'audio/mpeg';
    }
    // MP3 raw frame sync: 0xFF followed by bits 111 (0xE0)
    if (bytes[0] === 0xFF && (bytes[1] & 0xE0) === 0xE0) {
      return 'audio/mpeg';
    }
    // OGG container: 'OggS'
    if (bytes[0] === 0x4F && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
      return 'audio/ogg';
    }
    // WebM / MKV container (Opus / Vorbis): 0x1A 0x45 0xDF 0xA3
    if (bytes[0] === 0x1A && bytes[1] === 0x45 && bytes[2] === 0xDF && bytes[3] === 0xA3) {
      return 'audio/webm';
    }
    // AAC ADTS: 0xFF followed by bits 1111000x
    if (bytes[0] === 0xFF && (bytes[1] & 0xF6) === 0xF0) {
      return 'audio/aac';
    }
    // WAV: 'RIFF'
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
      return 'audio/wav';
    }
  } catch (e) {}
  return blob.type && blob.type.startsWith('audio/') ? blob.type : 'audio/mp4';
}

/**
 * Validate audio blob can be decoded by creating a temporary Audio element
 */
async function validatePlayableAudioBlob(blob) {
  if (!blob || blob.size < 10000) {
    throw new Error('קובץ שמע קטן מדי או לא תקין');
  }
  return new Promise((resolve, reject) => {
    let url = '';
    let a = null;
    let timer = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
      if (a) {
        a.removeAttribute('src');
        a.load();
        a = null;
      }
    };

    try {
      url = URL.createObjectURL(blob);
      a = new Audio();
      a.preload = 'metadata';

      timer = setTimeout(() => {
        cleanup();
        resolve(true); // Don't block if device took too long to parse metadata
      }, 1500);

      a.onloadedmetadata = () => {
        cleanup();
        resolve(true);
      };

      a.onerror = () => {
        const err = a?.error;
        cleanup();
        reject(new Error(`קובץ השמע פגום ולא ניתן לפענוח (קוד ${err?.code || 'unknown'})`));
      };

      a.src = url;
      a.load();
    } catch (e) {
      cleanup();
      resolve(true); // Fail-open on environment edge cases
    }
  });
}

/**
 * Download track audio as a Blob for offline playback with real-time progress & 3-stage auto-retry
 */
export async function downloadTrackAudioBlob(track, onProgress = null) {
  let lastErr = null;
  const estimatedBytes = Math.max(2200000, (Number(track?.durationSeconds) || 180) * 18000);

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const baseAudioUrl = getOfflineDownloadUrl(track);
      const audioUrl = `${baseAudioUrl}&dl=1&attempt=${attempt}&cb=${Date.now()}`;
      const response = await fetch(audioUrl);

      // Reject non-200 responses (strictly reject 206 Partial Content or redirects/errors)
      if (response.status !== 200) {
        throw new Error(`שרת החזיר סטטוס ${response.status} במקום 200 OK`);
      }

      const contentLengthHeader = response.headers.get('content-length');
      const expectedBytes = contentLengthHeader ? parseInt(contentLengthHeader, 10) : 0;
      const totalBytes = expectedBytes > 0 ? expectedBytes : estimatedBytes;

      let rawBlob;

      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        const chunks = [];
        let receivedBytes = 0;

        if (onProgress) onProgress(2, 0, totalBytes);

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            receivedBytes += value.byteLength;
            if (onProgress) {
              const pct = Math.min(99, Math.max(3, Math.round((receivedBytes / totalBytes) * 100)));
              onProgress(pct, receivedBytes, totalBytes);
            }
          }
        }

        // Verify full file was received if Content-Length was declared
        if (expectedBytes > 0 && receivedBytes < expectedBytes - 512) {
          throw new Error(`הורדה נחתכה באמצע: התקבלו ${receivedBytes} בתים מתוך ${expectedBytes}`);
        }

        rawBlob = new Blob(chunks);
      } else {
        rawBlob = await response.blob();
        if (expectedBytes > 0 && rawBlob.size < expectedBytes - 512) {
          throw new Error(`הורדה נחתכה באמצע: התקבלו ${rawBlob.size} בתים מתוך ${expectedBytes}`);
        }
      }

      if (rawBlob.size < 50 * 1024) {
        throw new Error('קובץ שמע קטן מדי (מתחת ל-50KB)');
      }

      // Sniff true magic bytes to assign exact audio/mpeg vs audio/mp4
      const trueMime = await sniffAudioBlobMime(rawBlob);
      const finalBlob = new Blob([rawBlob], { type: trueMime });

      // Validate decode in Audio element before saving to IndexedDB
      await validatePlayableAudioBlob(finalBlob);

      if (onProgress) onProgress(100, finalBlob.size, finalBlob.size);
      return finalBlob;
    } catch (err) {
      lastErr = err;
      if (attempt < 3) {
        await new Promise(r => setTimeout(r, attempt * 900));
      }
    }
  }

  throw lastErr || new Error('הורדת קובץ השמע נכשלה מהשרת.');
}

// Persistent resolved tracks cache in localStorage for 0ms repeat playback (V8 pure YouTube)
const RESOLVED_CACHE_KEY = 'spotifree_resolved_v8';
let persistedResolveCache = {};
try {
  localStorage.removeItem('spotifree_resolved_v4');
  localStorage.removeItem('spotifree_resolved_v5');
  localStorage.removeItem('spotifree_resolved_v6');
  localStorage.removeItem('spotifree_resolved_v7');
  const stored = localStorage.getItem(RESOLVED_CACHE_KEY);
  if (stored) {
    const parsed = JSON.parse(stored);
    if (parsed && typeof parsed === 'object') persistedResolveCache = parsed;
  }
} catch (e) {}

function saveToResolvedCache(key, data) {
  try {
    persistedResolveCache[key] = data;
    const keys = Object.keys(persistedResolveCache);
    if (keys.length > 500) {
      delete persistedResolveCache[keys[0]];
    }
    localStorage.setItem(RESOLVED_CACHE_KEY, JSON.stringify(persistedResolveCache));
  } catch (e) {}
}

/**
 * Check if a track already has a cached resolution synchronously
 */
export function getCachedTrackResolution(track) {
  if (!track) return null;
  const key = `${track.artist || ''}:::${track.title || ''}`.trim().toLowerCase();
  if (clientResolveCache.has(key)) return clientResolveCache.get(key);
  if (persistedResolveCache[key]) return persistedResolveCache[key];
  return null;
}

/**
 * Resolve track (e.g. Spotify imported track) to streamable YouTube videoId and individual artwork
 */
export async function resolveTrack(track, forceArtwork = false, forceRefresh = false) {
  const shouldRefresh = Boolean(forceRefresh || track?.forceRefresh || track?.refresh);

  if (!shouldRefresh && !forceArtwork && track.hasCustomArtwork !== false && track.studioResolvedV5) {
    if (track.streamableId && !track.streamableId.startsWith('sp_')) {
      return { streamableId: track.streamableId, thumbnail: track.thumbnail, hasCustomArtwork: true, studioResolvedV3: true, studioResolvedV4: true, studioResolvedV5: true };
    }
    if (track.id && !track.id.startsWith('sp_')) {
      return { streamableId: track.id, thumbnail: track.thumbnail, hasCustomArtwork: true, studioResolvedV3: true, studioResolvedV4: true, studioResolvedV5: true };
    }
  }

  const key = `${track.artist || ''}:::${track.title || ''}`.trim().toLowerCase();
  if (shouldRefresh) {
    clientResolveCache.delete(key);
    delete persistedResolveCache[key];
  } else {
    if (clientResolveCache.has(key)) {
      return clientResolveCache.get(key);
    }
    if (persistedResolveCache[key]) {
      clientResolveCache.set(key, persistedResolveCache[key]);
      return persistedResolveCache[key];
    }
  }

  const qs = shouldRefresh ? `?refresh=true&_cb=${Date.now()}` : '';
  const res = await fetchWithFailover(`/api/resolve${qs}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-cache'
    },
    body: JSON.stringify({
      track: { ...track, hasCustomArtwork: false, forceRefresh: shouldRefresh },
      forceRefresh: shouldRefresh
    })
  });
  if (!res.ok) throw new Error('Failed to resolve track to streamable source');
  const data = await res.json();
  data.studioResolvedV3 = true;
  data.studioResolvedV4 = true;
  data.studioResolvedV5 = true;

  if (clientResolveCache.size > 500) {
    const oldest = clientResolveCache.keys().next().value;
    clientResolveCache.delete(oldest);
  }
  clientResolveCache.set(key, data);
  saveToResolvedCache(key, data);

  return data;
}
