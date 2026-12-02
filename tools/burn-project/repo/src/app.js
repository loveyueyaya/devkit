'use strict';

const http = require('node:http');
const { Context } = require('./context');
const { Router, runChain } = require('./router');

function createApp(options) {
  const opts = options || {};
  const router = new Router();
  const logEnabled = opts.log !== false;
  const cors = opts.cors !== false;
  const corsOrigin = opts.corsOrigin || '*';

  // 内置中间件：记录开始时间
  function now() {
    return typeof process.hrtime.bigint === 'function'
      ? Number(process.hrtime.bigint() / 1000000n)
      : Date.now();
  }

  function logRequest(ctx, start) {
    if (!logEnabled) return;
    const dur = now() - start;
    const line = `${ctx.method} ${ctx.req.url} ${ctx.res.statusCode} ${dur}ms`;
    process.stdout.write(line + '\n');
  }

  async function handle(req, res) {
    const start = now();
    const ctx = new Context(req, res, app);

    let closed = false;
    const onClose = () => {
      closed = true;
    };
    res.on('close', onClose);

    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      res.removeListener('close', onClose);
      logRequest(ctx, start);
    };

    try {
      if (cors) {
        if (!res.headersSent) {
          res.setHeader('Access-Control-Allow-Origin', corsOrigin);
          res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,PATCH,HEAD,OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'Content-Type,Authorization');
          res.setHeader('Access-Control-Max-Age', '86400');
          res.setHeader('Vary', 'Origin');
        }
        if (req.method === 'OPTIONS') {
          res.statusCode = 204;
          res.end();
          done();
          return;
        }
      }

      const path = ctx.path;
      const chain = router.resolve(req.method, path);

      if (chain.length === 0) {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Not Found', path }));
        done();
        return;
      }

      await runChain(chain, ctx);

      if (!res.writableEnded) {
        if (ctx._bodyParsed && ctx._body === undefined) {
          // 无事发生
        }
        res.statusCode = res.statusCode === 200 && res.getHeader('Content-Type') ? res.statusCode : res.statusCode;
        res.end();
      }
      done();
    } catch (err) {
      if (res.writableEnded) {
        done();
        return;
      }
      const status = err && (err.status || err.statusCode) || 500;
      const payload = {
        error: status >= 500 ? 'Internal Server Error' : (err.message || 'Error'),
        status
      };
      if (status >= 500 && logEnabled) {
        process.stderr.write('[microx] ' + (err && err.stack ? err.stack : String(err)) + '\n');
      }
      try {
        if (!res.headersSent) {
          res.statusCode = status;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
        }
        res.end(JSON.stringify(payload));
      } catch (e) {
        try { res.destroy(); } catch (_) {}
      }
      done();
    }
  }

  const server = http.createServer((req, res) => {
    // 兜底防止 Promise 未捕获
    handle(req, res).catch((e) => {
      try {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
        }
        if (!res.writableEnded) res.end(JSON.stringify({ error: 'Internal Server Error', status: 500 }));
      } catch (_) {}
      if (logEnabled && e) process.stderr.write('[microx] unhandled: ' + (e.stack || e) + '\n');
    });
  });

  let shuttingDown = false;
  let sockets = new Set();
  server.on('connection', (sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
  });

  const app = {
    router,
    server,
    get(...args) { router.get(...args); return app; },
    post(...args) { router.post(...args); return app; },
    put(...args) { router.put(...args); return app; },
    delete(...args) { router.delete(...args); return app; },
    patch(...args) { router.patch(...args); return app; },
    head(...args) { router.head(...args); return app; },
    options(...args) { router.options(...args); return app; },
    use(...args) { router.use(...args); return app; },

    listen(port, host, cb) {
      if (typeof host === 'function') {
        cb = host;
        host = undefined;
      }
      return new Promise((resolve, reject) => {
        const onError = (e) => {
          server.removeListener('listening', onListening);
          reject(e);
        };
        const onListening = () => {
          server.removeListener('error', onError);
          const addr = server.address();
          if (typeof cb === 'function') cb(addr);
          resolve(addr);
        };
        server.once('error', onError);
        server.once('listening', onListening);
        if (host) server.listen(port, host);
        else server.listen(port);
      });
    },

    close() {
      return new Promise((resolve, reject) => {
        if (shuttingDown) return resolve();
        shuttingDown = true;
        // 主动断开空闲连接
        for (const sock of sockets) {
          sock.destroy();
        }
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },

    /**
     * 优雅关闭：停止接收新连接、等待既有请求完成、超时后强制关闭。
     */
    async shutdown(timeout) {
      if (shuttingDown) return;
      shuttingDown = true;
      const t = typeof timeout === 'number' ? timeout : 5000;
      return new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const timer = setTimeout(() => {
          for (const sock of sockets) {
            try { sock.destroy(); } catch (_) {}
          }
        }, t);
        if (timer.unref) timer.unref();
        server.close(() => {
          clearTimeout(timer);
          finish();
        });
        // 若没有活动连接，close 立即回调；额外兜底
        setTimeout(finish, t + 50);
      });
    }
  };

  // 进程信号：优雅关闭
  const onSignal = () => {
    app.shutdown().then(() => process.exit(0)).catch(() => process.exit(1));
  };
  if (!opts.noSignalHandlers) {
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
  }

  return app;
}

module.exports = { createApp };
