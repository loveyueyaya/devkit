const http = require('node:http');
const { URL } = require('node:url');
const store = require('./store');
const shortcode = require('./shortcode');

const PORT = Number(process.env.PORT) || 3000;
const RATE_LIMIT = 60;
const RATE_WINDOW_MS = 60 * 1000;

const rateMap = new Map();
const server = http.createServer(handleRequest);

function nowMs() {
  return Date.now();
}

function rateLimited(ip) {
  const t = nowMs();
  let bucket = rateMap.get(ip);
  if (!bucket || t - bucket.start >= RATE_WINDOW_MS) {
    bucket = { start: t, count: 0 };
    rateMap.set(ip, bucket);
  }
  bucket.count += 1;
  return bucket.count > RATE_LIMIT;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res, status, code, message) {
  sendJson(res, status, { error: { code, message } });
}

function readBody(req, limitBytes = 1024 * 100) {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      data += chunk.toString('utf8');
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function isValidUrl(str) {
  if (typeof str !== 'string' || str.length === 0) return false;
  let u;
  try {
    u = new URL(str);
  } catch (e) {
    return false;
  }
  return u.protocol === 'http:' || u.protocol === 'https:';
}

function isValidCode(code) {
  return typeof code === 'string' && /^[0-9a-zA-Z]{2,16}$/.test(code);
}

function shortUrlFor(req, code) {
  const host = req.headers.host || `localhost:${PORT}`;
  const proto = req.socket.encrypted ? 'https' : 'http';
  return `${proto}://${host}/${code}`;
}

function buildOn() {}

async function handleRequest(req, res) {
  let ip = req.socket.remoteAddress || 'unknown';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);

  if (rateLimited(ip)) {
    sendError(res, 429, 'RATE_LIMITED', '请求过多，请稍后再试');
    return;
  }

  let parsed;
  try {
    parsed = new URL(req.url, 'http://localhost');
  } catch (e) {
    sendError(res, 400, 'BAD_REQUEST', '非法请求 URL');
    return;
  }
  const pathname = parsed.pathname;
  const method = req.method || 'GET';

  try {
    if (pathname === '/api/health' && method === 'GET') {
      sendJson(res, 200, { ok: true, count: store.count() });
      return;
    }

    if (pathname === '/api/shorten') {
      if (method !== 'POST') {
        sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST');
        return;
      }
      let bodyText;
      try {
        bodyText = await readBody(req);
      } catch (err) {
        sendError(res, 400, 'BAD_REQUEST', '请求体读取失败或过大');
        return;
      }
      let body;
      try {
        body = bodyText ? JSON.parse(bodyText) : {};
      } catch (e) {
        sendError(res, 400, 'BAD_REQUEST', '请求体必须是合法 JSON');
        return;
      }
      const url = body && body.url;
      if (!isValidUrl(url)) {
        sendError(res, 400, 'BAD_REQUEST', 'url 必须是合法的 http/https 地址');
        return;
      }
      let code = body.code;
      if (code !== undefined && code !== null && code !== '') {
        if (!isValidCode(code)) {
          sendError(res, 400, 'BAD_REQUEST', '自定义 code 只能为 2-16 位字母数字');
          return;
        }
        if (store.get(code)) {
          sendError(res, 409, 'CONFLICT', '该 code 已被占用');
          return;
        }
      } else {
        let attempts = 0;
        do {
          code = shortcode.nextCode();
          attempts += 1;
          if (attempts > 20) {
            sendError(res, 500, 'INTERNAL', '无法生成唯一短码');
            return;
          }
        } while (store.get(code));
      }
      const created = store.create({ code, url });
      if (!created.ok) {
        sendError(res, 409, 'CONFLICT', '该 code 已被占用');
        return;
      }
      sendJson(res, 201, { code, shortUrl: shortUrlFor(req, code), url });
      return;
    }

    if (pathname.startsWith('/api/stats/')) {
      if (method !== 'GET') {
        sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET');
        return;
      }
      const code = decodeURIComponent(pathname.slice('/api/stats/'.length));
      if (!code) {
        sendError(res, 400, 'BAD_REQUEST', '缺少 code');
        return;
      }
      const item = store.stats(code);
      if (!item) {
        sendError(res, 404, 'NOT_FOUND', '短码不存在');
        return;
      }
      sendJson(res, 200, { code: item.code, url: item.url, clicks: item.clicks, createdAt: item.createdAt });
      return;
    }

    if (pathname.startsWith('/api/links/')) {
      if (method !== 'DELETE') {
        sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 DELETE');
        return;
      }
      const code = decodeURIComponent(pathname.slice('/api/links/'.length));
      if (!code) {
        sendError(res, 400, 'BAD_REQUEST', '缺少 code');
        return;
      }
      const removed = store.del(code);
      if (!removed) {
        sendError(res, 404, 'NOT_FOUND', '短码不存在');
        return;
      }
      res.writeHead(204);
      res.end();
      return;
    }

    // 短码跳转
    if (method === 'GET') {
      const code = decodeURIComponent(pathname.slice(1));
      if (!code) {
        sendError(res, 404, 'NOT_FOUND', '路径不存在');
        return;
      }
      const item = store.get(code);
      if (!item) {
        sendError(res, 404, 'NOT_FOUND', '短码不存在');
        return;
      }
      store.incr(code);
      res.writeHead(302, { Location: item.url });
      res.end();
      return;
    }

    sendError(res, 404, 'NOT_FOUND', '路径不存在');
  } catch (err) {
    sendError(res, 500, 'INTERNAL', '服务器内部错误');
  }
}

function shutdown(signal) {
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => {
    process.exit(0);
  }, 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

server.listen(PORT, () => {
  process.stdout.write(`short link server listening on http://localhost:${PORT}\n`);
});
