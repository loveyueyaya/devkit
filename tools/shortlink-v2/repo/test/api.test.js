'use strict';

const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

// 启动前设置临时数据库路径，必须在 require server 之前完成
const tmpDbPath = path.join(
  os.tmpdir(),
  `shortlink-test-${Date.now()}-${Math.random().toString(16).slice(2)}.db`
);
process.env.DB_PATH = tmpDbPath;

const { before, after, it } = test;

let server;
let baseUrl;
let createdCode;
let customCode;

function randomCustomCode() {
  return 'c' + Math.random().toString(36).slice(2, 8);
}

async function jsonRequest(url, options) {
  const res = await fetch(url, options);
  let body = null;
  const text = await res.text();
  if (text) {
    try {
      body = JSON.parse(text);
    } catch (e) {
      body = text;
    }
  }
  return { res, body };
}

before(async () => {
  const mod = require('../src/server.js');
  server = mod && mod.server ? mod.server : mod;
  assert.ok(server, 'server 实例必须存在');
  assert.strictEqual(typeof server.listen, 'function', 'server 必须可 listen');

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : address;
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve) => {
      server.close(() => resolve());
    });
  }
  if (fs.existsSync(tmpDbPath)) {
    try {
      fs.unlinkSync(tmpDbPath);
    } catch (e) {
      // 忽略清理失败
    }
  }
  // 尝试清理可能存在的附带文件（如 -wal / -shm）
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const p = tmpDbPath + suffix;
    if (fs.existsSync(p)) {
      try {
        fs.unlinkSync(p);
      } catch (e) {
        // 忽略
      }
    }
  }
});

it('POST /api/shorten 正常创建短链返回 201 和 7 位 code', async () => {
  const { res, body } = await jsonRequest(`${baseUrl}/api/shorten`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://example.com/some/long/path' }),
  });
  assert.strictEqual(res.status, 201);
  assert.ok(body && typeof body.code === 'string', '响应必须包含 code');
  assert.strictEqual(body.code.length, 7, 'code 必须是 7 位');
  createdCode = body.code;
});

it('POST /api/shorten 非法 url 返回 400', async () => {
  const { res } = await jsonRequest(`${baseUrl}/api/shorten`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'not-a-valid-url' }),
  });
  assert.strictEqual(res.status, 400);
});

it('POST /api/shorten 重复自定义 code 返回 409', async () => {
  customCode = randomCustomCode();
  const first = await jsonRequest(`${baseUrl}/api/shorten`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://example.com/first', code: customCode }),
  });
  assert.ok(
    first.res.status === 201 || first.res.status === 200,
    `首次创建自定义 code 应成功，实际 ${first.res.status}`
  );

  const second = await jsonRequest(`${baseUrl}/api/shorten`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://example.com/second', code: customCode }),
  });
  assert.strictEqual(second.res.status, 409);
});

it('GET /:code 返回 302 且 Location 正确', async () => {
  assert.ok(createdCode, '前置创建短链必须成功');
  const res = await fetch(`${baseUrl}/${createdCode}`, { redirect: 'manual' });
  assert.strictEqual(res.status, 302);
  assert.strictEqual(res.headers.get('location'), 'https://example.com/some/long/path');
});

it('GET /api/stats/:code 的 clicks 已累加', async () => {
  assert.ok(createdCode, '前置创建短链必须成功');
  const { res, body } = await jsonRequest(`${baseUrl}/api/stats/${createdCode}`);
  assert.strictEqual(res.status, 200);
  assert.ok(body && typeof body.clicks === 'number', '统计必须包含数字 clicks');
  assert.ok(body.clicks >= 1, `clicks 应至少为 1，实际 ${body.clicks}`);
});

it('DELETE 后 GET 返回 404', async () => {
  assert.ok(customCode, '前置自定义 code 必须成功');
  const delRes = await fetch(`${baseUrl}/api/shorten/${customCode}`, {
    method: 'DELETE',
  });
  assert.ok(
    delRes.status === 200 || delRes.status === 204,
    `删除应成功，实际 ${delRes.status}`
  );

  const getRes = await fetch(`${baseUrl}/${customCode}`, { redirect: 'manual' });
  assert.strictEqual(getRes.status, 404);
});

it('GET /api/health 返回 200', async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.strictEqual(res.status, 200);
});
