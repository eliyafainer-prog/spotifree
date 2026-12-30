const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
require('dotenv').config();

const apiRoutes = require('./routes/api');

const app = express();
app.disable('x-powered-by');
app.disable('etag');

const PORT = process.env.PORT || 5050;
const DEBUG_HTTP = process.env.DEBUG_HTTP === 'true';

// Middlewares
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Range', 'Authorization'],
  exposedHeaders: ['X-Stream-Mode'],
  maxAge: 86400
}));

app.use(express.json({ limit: '64kb' }));

// Async non-blocking gzip compression for /api JSON responses (zero double stringify, zero SHA-1 ETag overhead)
app.use('/api', (req, res, next) => {
  if (req.path.includes('/stream/pipe') || req.path.includes('/offline/download')) {
    return next();
  }
  const acceptGzip = String(req.headers['accept-encoding'] || '').includes('gzip');
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    try {
      const jsonStr = JSON.stringify(body);
      if (jsonStr === undefined) return originalJson(body);
      const rawBuf = Buffer.from(jsonStr, 'utf8');
      if (acceptGzip && rawBuf.length > 1024) {
        zlib.gzip(rawBuf, { level: 3 }, (err, gz) => {
          if (err || res.headersSent) {
            if (!res.headersSent) {
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.setHeader('Content-Length', String(rawBuf.length));
              res.end(rawBuf);
            }
            return;
          }
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Vary', 'Accept-Encoding');
          res.setHeader('Content-Length', String(gz.length));
          res.end(gz);
        });
        return res;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Length', String(rawBuf.length));
      res.end(rawBuf);
      return res;
    } catch (e) {
      return originalJson(body);
    }
  };
  next();
});

// Lightweight request logger (avoids sync stdout stalls on 0.1 vCPU; logs slow or failing requests)
app.use((req, res, next) => {
  const t0 = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - t0;
    if (DEBUG_HTTP || res.statusCode >= 400 || ms > 1000) {
      console.log(`[HTTP] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${ms}ms)`);
    }
  });
  next();
});

// Routes
app.use('/api', apiRoutes);

// Health check
app.get('/health', (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end('{"status":"ok","app":"SpotiFree Server","version":"1.0.0"}');
});

// Direct APK download route for mobile installation
const apkCandidates = [
  path.join(__dirname, '../../client/android/app/build/outputs/apk/debug/app-debug.apk'),
  path.join(__dirname, '../../SpotiFree.apk'),
  path.join(process.cwd(), 'SpotiFree.apk')
];

app.get(['/spotifree.apk', '/download/apk', '/app.apk'], (req, res) => {
  for (const p of apkCandidates) {
    if (fs.existsSync(p)) {
      return res.download(p, 'SpotiFree.apk');
    }
  }
  res.status(404).send('APK not found. Please build the Android app first.');
});

// Serve production client build with in-memory pre-gzipped assets & index.html (0 disk I/O on hot path!)
const distPath = path.join(__dirname, '../../client/dist');
const gzipStaticCache = new Map();
const MAX_STATIC_CACHE = 50;

let cachedIndexRaw = null;
let cachedIndexGz = null;
let cachedIndexMtime = 0;

function getIndexHtmlBuffers(indexFilePath) {
  try {
    const stat = fs.statSync(indexFilePath);
    if (cachedIndexRaw && stat.mtimeMs === cachedIndexMtime) {
      return { raw: cachedIndexRaw, gz: cachedIndexGz };
    }
    const raw = fs.readFileSync(indexFilePath);
    const gz = zlib.gzipSync(raw, { level: 6 });
    cachedIndexRaw = raw;
    cachedIndexGz = gz;
    cachedIndexMtime = stat.mtimeMs;
    return { raw, gz };
  } catch (e) {
    return null;
  }
}

if (fs.existsSync(distPath)) {
  const indexHtmlPath = path.join(distPath, 'index.html');
  // Pre-load index.html into memory at boot
  getIndexHtmlBuffers(indexHtmlPath);

  // Fast in-memory gzipped serving for Vite hashed JS/CSS bundles (checks RAM before disk!)
  app.get('/assets/:file', (req, res, next) => {
    const file = path.basename(req.params.file || '');
    if (!/\.(js|css|svg)$/.test(file)) return next();

    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    const contentType = file.endsWith('.js')
      ? 'application/javascript; charset=utf-8'
      : file.endsWith('.css')
      ? 'text/css; charset=utf-8'
      : 'image/svg+xml';

    if (acceptEncoding.includes('gzip')) {
      const cachedGz = gzipStaticCache.get(file);
      if (cachedGz) {
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(cachedGz.length));
        return res.end(cachedGz);
      }

      const fullPath = path.join(distPath, 'assets', file);
      fs.readFile(fullPath, (readErr, buf) => {
        if (readErr) return next();
        zlib.gzip(buf, { level: 6 }, (gzErr, gz) => {
          if (res.headersSent) return;
          res.setHeader('Content-Type', contentType);
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          res.setHeader('Vary', 'Accept-Encoding');
          if (gzErr) {
            res.setHeader('Content-Length', String(buf.length));
            return res.end(buf);
          }
          if (gzipStaticCache.size >= MAX_STATIC_CACHE) {
            gzipStaticCache.delete(gzipStaticCache.keys().next().value);
          }
          gzipStaticCache.set(file, gz);
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Content-Length', String(gz.length));
          res.end(gz);
        });
      });
      return;
    }

    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return next();
  });

  app.use(express.static(distPath, {
    index: false,
    etag: false,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    }
  }));

  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/health')) {
      return next();
    }
    const htmlBufs = getIndexHtmlBuffers(indexHtmlPath);
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Vary', 'Accept-Encoding');
    if (htmlBufs) {
      if (String(req.headers['accept-encoding'] || '').includes('gzip') && htmlBufs.gz) {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(htmlBufs.gz.length));
        return res.end(htmlBufs.gz);
      }
      res.setHeader('Content-Length', String(htmlBufs.raw.length));
      return res.end(htmlBufs.raw);
    }
    res.sendFile(indexHtmlPath);
  });
}

const { initTunnelSupervisor } = require('./services/tunnelSupervisor');
const { warmHomeCatalog } = require('./services/search');
const { getYoutubeVisitorId, probeCloudBotGateOnBoot } = require('./services/stream');
const { prewarmYoutubeSockets } = require('./services/httpAgent');

app.listen(PORT, '0.0.0.0', () => {
  console.log(`🎵 SpotiFree Unified Server running on http://localhost:${PORT}`);
  console.log(`🌐 Available on your local network on port ${PORT}`);
  if (process.env.ENABLE_LOCAL_TUNNEL === 'true') {
    initTunnelSupervisor();
  }
  // Pre-warm TLS Keep-Alive sockets + YouTube VisitorId immediately (saves ~200-350ms on first interaction!)
  prewarmYoutubeSockets();
  getYoutubeVisitorId()
    .then(() => probeCloudBotGateOnBoot())
    .catch(() => {});
  // Refresh home catalog gently 2 minutes after boot so immediate wake-up searches get 100% of Render's CPU
  setTimeout(() => warmHomeCatalog(), 120000);
});
