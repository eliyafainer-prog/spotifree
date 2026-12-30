const https = require('https');

/**
 * Unified HTTP Keep-Alive Agent shared across search, stream, lyrics, and offline downloads.
 * Eliminates redundant DNS/TCP/TLS handshakes and caps idle sockets for Render 512MB RAM.
 */
const sharedHttpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30000,
  maxSockets: 48,
  maxFreeSockets: 12,
  timeout: 60000
});

/**
 * Gently pre-warm TLS Keep-Alive sockets to YouTube search & suggest hosts at boot (0-byte HEAD, ~0% CPU).
 */
function prewarmYoutubeSockets() {
  const urls = [
    'https://music.youtube.com/generate_204',
    'https://suggestqueries-clients6.youtube.com/generate_204'
  ];
  for (const url of urls) {
    try {
      const req = https.request(url, {
        method: 'HEAD',
        agent: sharedHttpsAgent,
        timeout: 2500
      }, (res) => {
        res.resume();
      });
      req.on('error', () => {});
      req.on('timeout', () => req.destroy());
      req.end();
    } catch (e) {}
  }
}

module.exports = {
  sharedHttpsAgent,
  prewarmYoutubeSockets
};
