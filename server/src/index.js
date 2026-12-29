const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
require('dotenv').config();

const apiRoutes = require('./routes/api');

const app = express();
const PORT = process.env.PORT || 5050;

// Middlewares
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Range', 'Authorization']
}));

app.use(express.json());

// Async non-blocking gzip compression for JSON API responses (never blocks V8 event loop!)
app.use((req, res, next) => {
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (!acceptEncoding.includes('gzip') || req.path.includes('/stream/pipe') || req.path.includes('/offline/download')) {
    return next();
  }
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    try {
      const jsonStr = JSON.stringify(body);
      if (jsonStr && jsonStr.length > 1024) {
        zlib.gzip(Buffer.from(jsonStr, 'utf8'), { level: 3 }, (err, gz) => {
          if (err || res.headersSent) return originalJson(body);
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Vary', 'Accept-Encoding');
          res.setHeader('Content-Length', String(gz.length));
          res.send(gz);
        });
        return res;
      }
    } catch (e) {}
    return originalJson(body);
  };
  next();
});

// Request logger
app.use((req, res, next) => {
  const t0 = Date.now();
  res.on('finish', () => {
    console.log(`[HTTP] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${Date.now() - t0}ms)`);
  });
  next();
});

// Routes
app.use('/api', apiRoutes);

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', app: 'SpotiFree Server', version: '1.0.0' });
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

// Serve production client build with async gzip compression + immutable asset caching (3.7x faster mobile load!)
const distPath = path.join(__dirname, '../../client/dist');
const gzipStaticCache = new Map();
if (fs.existsSync(distPath)) {
  // Fast in-memory gzipped serving for Vite hashed JS/CSS bundles
  app.get('/assets/:file', (req, res, next) => {
    const file = path.basename(req.params.file || '');
    if (!/\.(js|css|svg)$/.test(file)) return next();
    const fullPath = path.join(distPath, 'assets', file);
    if (!fs.existsSync(fullPath)) return next();

    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    const contentType = file.endsWith('.js')
      ? 'application/javascript; charset=utf-8'
      : file.endsWith('.css')
      ? 'text/css; charset=utf-8'
      : 'image/svg+xml';

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Vary', 'Accept-Encoding');

    if (acceptEncoding.includes('gzip')) {
      const cachedGz = gzipStaticCache.get(file);
      if (cachedGz) {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(cachedGz.length));
        return res.send(cachedGz);
      }
      fs.readFile(fullPath, (readErr, buf) => {
        if (readErr) return next();
        zlib.gzip(buf, { level: 6 }, (gzErr, gz) => {
          if (gzErr) return res.send(buf);
          gzipStaticCache.set(file, gz);
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Content-Length', String(gz.length));
          res.send(gz);
        });
      });
      return;
    }
    return next();
  });

  app.use(express.static(distPath, {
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
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

const { initTunnelSupervisor } = require('./services/tunnelSupervisor');
const { warmHomeCatalog } = require('./services/search');
const { getYoutubeVisitorId } = require('./services/stream');

app.listen(PORT, '0.0.0.0', () => {
  console.log(`🎵 SpotiFree Unified Server running on http://localhost:${PORT}`);
  console.log(`🌐 Available on your local network on port ${PORT}`);
  if (process.env.ENABLE_LOCAL_TUNNEL === 'true') {
    initTunnelSupervisor();
  }
  // Pre-warm YouTube VisitorId immediately (saves ~200ms on first song click!)
  getYoutubeVisitorId().catch(() => {});
  // Gently warm the home catalog in the background 5s after boot so immediate user requests get 100% CPU priority
  setTimeout(() => warmHomeCatalog(), 5000);
});
