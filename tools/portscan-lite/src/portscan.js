'use strict';

const net = require('node:net');

/**
 * 20 个常见端口的服务名映射。
 */
const SERVICE_NAMES = {
  21: 'ftp',
  22: 'ssh',
  23: 'telnet',
  25: 'smtp',
  53: 'dns',
  80: 'http',
  110: 'pop3',
  143: 'imap',
  443: 'https',
  445: 'smb',
  1433: 'mssql',
  3306: 'mysql',
  3389: 'rdp',
  5432: 'postgres',
  6379: 'redis',
  8080: 'http-alt',
  8443: 'https-alt',
  9200: 'elasticsearch',
  27017: 'mongodb',
  11211: 'memcached',
};

const DEFAULT_TIMEOUT_MS = 2000;
const DEFAULT_CONCURRENCY = 100;

function normalizePort(port) {
  const n = Number(port);
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    return null;
  }
  return n;
}

function normalizeTimeout(timeoutMs) {
  const n = Number(timeoutMs);
  if (!Number.isFinite(n) || n <= 0) {
    return DEFAULT_TIMEOUT_MS;
  }
  return Math.floor(n);
}

function serviceFor(port) {
  return Object.prototype.hasOwnProperty.call(SERVICE_NAMES, port)
    ? SERVICE_NAMES[port]
    : null;
}

/**
 * 探测单个 TCP 端口是否开放。
 * 任何错误（拒绝连接、DNS 解析失败、超时）都只体现为 open:false，不抛异常。
 *
 * @param {string} host
 * @param {number} port
 * @param {number} [timeoutMs]
 * @returns {Promise<{port: number, open: boolean, service: string|null, latencyMs: number}>}
 */
function scanPort(host, port, timeoutMs) {
  const targetPort = normalizePort(port);
  const timeout = normalizeTimeout(timeoutMs);

  if (targetPort === null || typeof host !== 'string' || host.length === 0) {
    return Promise.resolve({
      port: targetPort === null ? port : targetPort,
      open: false,
      service: null,
      latencyMs: 0,
    });
  }

  return new Promise((resolve) => {
    const startedAt = process.hrtime.bigint();
    let settled = false;
    let socket = null;

    const finish = (open) => {
      if (settled) {
        return;
      }
      settled = true;

      const elapsedNs = process.hrtime.bigint() - startedAt;
      const latencyMs = Math.round((Number(elapsedNs) / 1e6) * 100) / 100;

      if (socket) {
        socket.removeAllListeners();
        socket.destroy();
      }

      resolve({
        port: targetPort,
        open,
        service: open ? serviceFor(targetPort) : null,
        latencyMs,
      });
    };

    try {
      socket = net.connect({ host, port: targetPort });
    } catch (err) {
      finish(false);
      return;
    }

    socket.setTimeout(timeout);

    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.once('close', () => finish(false));
  });
}

/**
 * 扫描 [start, end] 闭区间端口，自带并发池。
 *
 * @param {string} host
 * @param {number} start
 * @param {number} end
 * @param {{timeoutMs?: number, concurrency?: number, onProgress?: (done: number, total: number) => void}} [options]
 * @returns {Promise<Array<{port: number, open: boolean, service: string|null, latencyMs: number}>>}
 */
function scanRange(host, start, end, options) {
  const opts = options && typeof options === 'object' ? options : {};

  const from = normalizePort(start);
  const to = normalizePort(end);
  const timeout = normalizeTimeout(opts.timeoutMs);

  let concurrency = Number(opts.concurrency);
  if (!Number.isFinite(concurrency) || concurrency < 1) {
    concurrency = DEFAULT_CONCURRENCY;
  }
  concurrency = Math.floor(concurrency);

  const onProgress =
    typeof opts.onProgress === 'function' ? opts.onProgress : null;

  if (from === null || to === null) {
    return Promise.resolve([]);
  }

  const low = Math.min(from, to);
  const high = Math.max(from, to);
  const ports = [];
  for (let p = low; p <= high; p += 1) {
    ports.push(p);
  }

  const total = ports.length;
  const results = new Array(total);

  if (total === 0) {
    return Promise.resolve(results);
  }

  return new Promise((resolve) => {
    let nextIndex = 0;
    let done = 0;
    let running = 0;
    let finished = false;

    const report = () => {
      if (onProgress) {
        try {
          onProgress(done, total);
        } catch (err) {
          /* 进度回调异常不影响扫描 */
        }
      }
    };

    const complete = () => {
      if (finished) {
        return;
      }
      finished = true;
      resolve(results);
    };

    const launchNext = () => {
      if (finished) {
        return;
      }

      if (done >= total) {
        complete();
        return;
      }

      while (running < concurrency && nextIndex < total) {
        const index = nextIndex;
        nextIndex += 1;
        running += 1;

        scanPort(host, ports[index], timeout)
          .catch(() => ({
            port: ports[index],
            open: false,
            service: null,
            latencyMs: 0,
          }))
          .then((result) => {
            results[index] = result;
            running -= 1;
            done += 1;
            report();
            launchNext();
          });
      }

      if (running === 0 && nextIndex >= total && done >= total) {
        complete();
      }
    };

    launchNext();
  });
}

module.exports = { scanPort, scanRange, SERVICE_NAMES };
