// LANslide server: serves the client over HTTP and runs rooms over a WebSocket.
//   node server/index.js        (PORT and HOST env vars override 7777 / 0.0.0.0)

import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { WS_PATH, cleanRoom } from '../shared/protocol.js';
import { Room } from './room.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT_DIR = path.join(ROOT, 'client');
const SHARED_DIR = path.join(ROOT, 'shared');
const HEARTBEAT_MS = 15000;
const MAX_PAYLOAD = 16 * 1024;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

// server/bot.js is written separately; without it the server still runs and addBot answers 'busy'.
async function loadBotFactory() {
  try {
    const mod = await import('./bot.js');
    if (typeof mod.createBot === 'function') return mod.createBot;
    console.warn('server/bot.js has no createBot export; AI players are disabled.');
  } catch (err) {
    if (err.code === 'ERR_MODULE_NOT_FOUND' && String(err.message).includes('bot.js')) {
      console.warn('server/bot.js not found; AI players are disabled.');
    } else {
      console.warn('server/bot.js failed to load; AI players are disabled:', err.message);
    }
  }
  return null;
}

export function lanUrls(port) {
  const urls = [];
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if ((a.family === 'IPv4' || a.family === 4) && !a.internal) urls.push(`http://${a.address}:${port}`);
    }
  }
  return urls;
}

// Maps a URL path to a file inside client/ or shared/, or null if it would escape them.
function resolveStatic(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  let base = CLIENT_DIR;
  let rel = decoded;
  if (decoded === '/shared' || decoded.startsWith('/shared/')) {
    base = SHARED_DIR;
    rel = decoded.slice('/shared'.length);
  }
  if (rel === '' || rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(base, '.' + path.posix.normalize('/' + rel));
  if (file !== base && !file.startsWith(base + path.sep)) return null;
  return file;
}

function sendText(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
  res.end(body);
}

// A short fingerprint of everything the browser loads. The page points at its stylesheet and
// script under /v/<fingerprint>/, so a proxy or browser that keeps files for hours (Cloudflare
// does) can never pair a new page with old code: new code means new addresses.
async function assetVersion() {
  const hash = createHash('sha1');
  for (const dir of [CLIENT_DIR, SHARED_DIR]) {
    const names = (await readdir(dir, { recursive: true })).sort();
    for (const name of names) {
      if (!TYPES[path.extname(name).toLowerCase()]) continue;
      hash.update(name);
      hash.update(await readFile(path.join(dir, name)));
    }
  }
  return hash.digest('hex').slice(0, 10);
}

const VERSIONED = /^\/v\/[a-z0-9]+(?=\/)/;

async function serveStatic(req, res) {
  let pathname = new URL(req.url, 'http://x').pathname;
  const versioned = VERSIONED.test(pathname);
  if (versioned) pathname = pathname.replace(VERSIONED, '');
  const file = resolveStatic(pathname);
  const type = file && TYPES[path.extname(file).toLowerCase()];
  if (!type) return sendText(res, 404, 'Not found');
  try {
    const info = await stat(file);
    if (!info.isFile()) return sendText(res, 404, 'Not found');
    let body = await readFile(file);
    let cache = versioned ? 'public, max-age=31536000, immutable' : 'no-cache';
    if (file === path.join(CLIENT_DIR, 'index.html')) {
      const v = await assetVersion();
      body = Buffer.from(
        body.toString('utf8').replace('href="style.css"', `href="v/${v}/style.css"`).replace('src="js/main.js"', `src="v/${v}/js/main.js"`),
      );
      cache = 'no-store';
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length, 'Cache-Control': cache });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    sendText(res, 404, 'Not found');
  }
}

// Each room can run up to five bots; this keeps a public server from being filled with them.
const MAX_ROOMS = Number(process.env.MAX_ROOMS) || 40;

export async function startServer({ port = 7777, host = '0.0.0.0', createBot } = {}) {
  const botFactory = createBot === undefined ? await loadBotFactory() : createBot;
  const rooms = new Map();
  let actualPort = port;

  function getRoom(name) {
    let room = rooms.get(name);
    if (!room) {
      if (rooms.size >= MAX_ROOMS) return null;
      room = new Room({
        name,
        createBot: botFactory,
        onEmpty: (r) => rooms.get(name) === r && rooms.delete(name),
      });
      rooms.set(name, room);
    }
    return room;
  }

  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method not allowed');
    const pathname = new URL(req.url, 'http://x').pathname;
    if (pathname === '/api/info') {
      return sendText(res, 200, JSON.stringify({ port: actualPort, urls: lanUrls(actualPort) }), TYPES['.json']);
    }
    serveStatic(req, res).catch(() => {
      if (!res.headersSent) sendText(res, 500, 'Server error');
    });
  });

  const wss = new WebSocketServer({ server, path: WS_PATH, maxPayload: MAX_PAYLOAD });
  wss.on('error', () => {}); // ws re-emits the http server's errors, which are handled below

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    let room = null;
    let player = null;
    const conn = {
      send(msg) {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
      },
      close() {
        ws.close();
      },
    };

    ws.on('pong', () => {
      ws.isAlive = true;
    });
    ws.on('error', () => {}); // 'close' follows; nothing else to do
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.t !== 'string') return;
      try {
        if (!player) {
          if (msg.t !== 'join') return;
          const r = getRoom(cleanRoom(msg.room));
          if (!r) {
            conn.send({ t: 'error', key: 'busy' });
            return;
          }
          const p = r.join(conn, msg);
          if (p) {
            room = r;
            player = p;
          } else if (r.players.length === 0) {
            r.destroy();
          }
        } else if (msg.t !== 'join') {
          room.handle(player, msg);
        }
      } catch (err) {
        console.error('error handling message:', err);
      }
    });
    ws.on('close', () => {
      try {
        if (room && player) room.leave(player);
      } catch (err) {
        console.error('error on leave:', err);
      }
      room = null;
      player = null;
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        // socket is going away
      }
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  await new Promise((resolve, reject) => {
    const onError = (err) => {
      clearInterval(heartbeat);
      reject(err);
    };
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  actualPort = server.address().port;
  server.on('error', (err) => console.error('http server error:', err.message));

  return {
    port: actualPort,
    host,
    rooms,
    botsEnabled: Boolean(botFactory),
    urls: lanUrls(actualPort),
    close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      for (const room of rooms.values()) room.destroy();
      return new Promise((resolve) => {
        wss.close(() => server.close(() => resolve()));
      });
    },
  };
}

const isMain = import.meta.main ?? (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url));

if (isMain) {
  const port = Number(process.env.PORT) || 7777;
  const host = process.env.HOST || '0.0.0.0';
  process.on('uncaughtException', (err) => console.error('unexpected error:', err));
  try {
    const srv = await startServer({ port, host });
    const lines = [
      '',
      '  LANslide is up!',
      '',
      `  On this computer:  http://localhost:${srv.port}`,
      ...srv.urls.map((u) => `  On the LAN:        ${u}`),
      '',
      srv.urls.length ? '  Tell your friends to open one of the LAN addresses.' : '  No LAN address found; only this computer can join.',
      srv.botsEnabled ? '' : '  (AI players are disabled: server/bot.js is not available.)',
      '',
    ];
    console.log(lines.join('\n'));
    const shutdown = () => srv.close().then(() => process.exit(0));
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Close the other program or run with PORT=<another port>.`);
    } else if (err.code === 'EACCES') {
      console.error(`Not allowed to listen on port ${port}. Try PORT=7777 or another port above 1024.`);
    } else {
      console.error('Could not start the server:', err.message);
    }
    process.exit(1);
  }
}
