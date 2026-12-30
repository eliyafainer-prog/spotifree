const express = require('express');
const router = express.Router();
const {
  searchTracks,
  getSearchSuggestions,
  getHomeCatalogPayload,
  slimClientTrack
} = require('../services/search');
const { getAudioStreamUrl, pipeStream, prefetchTracks, isCloudBotGated } = require('../services/stream');
const { pipeOfflineDownload } = require('../services/offlineDownloader');
const { getLyrics } = require('../services/lyrics');
const { universalImport, resolveTrackToStreamableId } = require('../services/importer');
const { setRegisteredTunnel, getRegisteredTunnel } = require('../services/tunnelState');

/**
 * Health check under /api
 */
router.get('/health', (req, res) => {
  const streamMode = isCloudBotGated() ? 'client-yt' : 'server-pipe';
  res.setHeader('X-Stream-Mode', streamMode);
  res.json({
    status: 'ok',
    app: 'SpotiFree Server',
    version: '1.0.0',
    streamMode,
    activeTunnel: null
  });
});

/**
 * Register active dynamic tunnel (called by local PC server)
 */
router.post('/tunnel/register', (req, res) => {
  const { tunnelUrl } = req.body;
  if (tunnelUrl && typeof tunnelUrl === 'string') {
    setRegisteredTunnel(tunnelUrl);
    console.log(`[API] Dynamic tunnel registered: ${tunnelUrl}`);
    return res.json({ ok: true, tunnelUrl });
  }
  res.status(400).json({ error: 'tunnelUrl string is required' });
});

/**
 * Get active dynamic tunnel (called by mobile/web clients)
 */
router.get('/tunnel/active', (req, res) => {
  const tunnel = getRegisteredTunnel();
  res.json({
    tunnelUrl: tunnel.url || null,
    isAlive: tunnel.isFresh,
    registeredAt: tunnel.lastHeartbeat
  });
});

/**
 * Real-time autocomplete suggestions (~90ms fresh, 0ms cached)
 */
router.get('/suggest', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ suggestions: [] });
  }
  try {
    const suggestions = await getSearchSuggestions(q);
    res.setHeader(
      'Cache-Control',
      suggestions.length > 0 ? 'public, max-age=3600, stale-while-revalidate=86400' : 'no-store'
    );
    res.json({ suggestions });
  } catch (err) {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ suggestions: [] });
  }
});

/**
 * Search tracks (slimmed wire payload -40% bytes + HTTP SWR cache)
 */
router.get('/search', async (req, res) => {
  const q = req.query.q;
  if (!q) {
    return res.status(400).json({ error: 'Query parameter q is required' });
  }

  try {
    const limit = Math.min(100, Math.max(10, Number(req.query.limit) || 60));
    const tracks = await searchTracks(q, limit);
    const slimTracks = tracks.map(slimClientTrack);
    if (slimTracks.length > 0) {
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    } else {
      res.setHeader('Cache-Control', 'no-store');
    }
    res.json({ tracks: slimTracks });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get trending & curated home catalog from pre-serialized/pre-gzipped buffer (~0.1ms CPU, 304 ETag)
 */
router.get('/trending', async (req, res) => {
  try {
    const payload = await getHomeCatalogPayload();
    res.setHeader('X-Stream-Mode', isCloudBotGated() ? 'client-yt' : 'server-pipe');
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=1800');
    res.setHeader('Vary', 'Accept-Encoding');
    if (payload.etag) {
      res.setHeader('ETag', payload.etag);
      if (req.headers['if-none-match'] === payload.etag) {
        return res.status(304).end();
      }
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const acceptGzip = String(req.headers['accept-encoding'] || '').includes('gzip');
    if (acceptGzip && payload.gzBuf) {
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', String(payload.gzBuf.length));
      return res.end(payload.gzBuf);
    }
    res.setHeader('Content-Length', String(payload.rawBuf.length));
    return res.end(payload.rawBuf);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get stream URL directly
 */
router.get('/stream/:id', async (req, res) => {
  const { id } = req.params;
  const fallbackQuery = req.query.q || null;
  const meta = {
    durationSeconds: Number(req.query.dur) || 0,
    title: req.query.title || '',
    artist: req.query.artist || '',
    album: req.query.album || ''
  };
  try {
    const streamUrl = await getAudioStreamUrl(id, fallbackQuery, true, meta);
    res.setHeader('Cache-Control', 'private, max-age=120');
    res.json({ streamUrl, proxyUrl: `/api/stream/pipe/${id}${fallbackQuery ? `?q=${encodeURIComponent(fallbackQuery)}` : ''}` });
  } catch (err) {
    res.status(err?.statusCode || 500).json({ error: err.message });
  }
});

/**
 * Pipe audio stream with HTTP Range requests support
 */
router.get('/stream/pipe/:id', (req, res) => {
  const { id } = req.params;
  const fallbackQuery = req.query.q || null;
  const meta = {
    durationSeconds: Number(req.query.dur) || 0,
    title: req.query.title || '',
    artist: req.query.artist || '',
    album: req.query.album || ''
  };
  pipeStream(id, req, res, fallbackQuery, meta);
});

/**
 * Dedicated offline download endpoint (multi-query fallbacks)
 */
router.get('/offline/download/:id', (req, res) => {
  const meta = {
    durationSeconds: Number(req.query.dur) || 0,
    title: req.query.title || '',
    artist: req.query.artist || '',
    album: req.query.album || ''
  };
  pipeOfflineDownload(req.params.id, req, res, req.query.q || null, meta);
});

/**
 * Prefetch stream URLs in the background for instant playback of next tracks
 */
router.post('/stream/prefetch', (req, res) => {
  const { tracks } = req.body || {};
  if (Array.isArray(tracks)) {
    prefetchTracks(tracks);
  }
  res.json({ ok: true });
});

/**
 * Resolve track (e.g. Spotify track) to streamable YouTube ID
 */
router.post('/resolve', async (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  const { track, forceRefresh, refresh } = req.body || {};
  if (!track) {
    return res.status(400).json({ error: 'Track object is required' });
  }

  const shouldRefresh = Boolean(
    forceRefresh ||
    refresh ||
    track.forceRefresh ||
    track.refresh ||
    req.query.refresh === 'true' ||
    req.query.forceRefresh === 'true'
  );

  try {
    const resolved = await resolveTrackToStreamableId(track, shouldRefresh);
    res.json(resolved);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Import playlist from Spotify or YouTube URL
 */
router.post('/import', async (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  const { url, forceRefresh, refresh } = req.body || {};
  if (!url) {
    return res.status(400).json({ error: 'URL is required' });
  }

  const shouldRefresh = Boolean(
    forceRefresh === true ||
    refresh === true ||
    req.query.refresh === 'true' ||
    req.query.forceRefresh === 'true'
  );

  try {
    const playlist = await universalImport(url, shouldRefresh);
    res.json({ playlist });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * Get synced lyrics (cached for 24h when found, 5m on miss)
 */
router.get('/lyrics', async (req, res) => {
  const { track, artist, duration } = req.query;
  if (!track || !artist) {
    return res.status(400).json({ error: 'track and artist query params are required' });
  }

  try {
    const lyricsData = await getLyrics(track, artist, duration ? parseFloat(duration) : null);
    const hasLyrics = Boolean(lyricsData?.synced?.length || lyricsData?.plain?.length);
    res.setHeader(
      'Cache-Control',
      hasLyrics ? 'public, max-age=86400, stale-while-revalidate=604800' : 'public, max-age=300'
    );
    res.json(lyricsData);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
