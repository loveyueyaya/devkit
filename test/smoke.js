#!/usr/bin/env node
'use strict';
/** devkit/test/smoke.js — 冒烟测试：每个子命令跑一次，验证不崩 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BIN = path.join(__dirname, '..', 'bin', 'devkit');
let pass = 0, fail = 0;
const check = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓ ${n}`) } else { fail++; console.log(`  ✗ ${n}  ${d}`) } };

function run(args, input) {
  try {
    const out = execFileSync(process.execPath, [BIN, ...args], {
      encoding: 'utf8', timeout: 60000, input,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { ok: true, out };
  } catch (e) {
    return { ok: false, out: (e.stdout || '') + (e.stderr || ''), code: e.status };
  }
}

console.log('devkit 冒烟测试\n');

// 1. list
{
  const r = run(['list']);
  check('devkit list 退出 0', r.ok, r.out.slice(0, 100));
  check('list 含 6 个命令', ['csv', 'log', 'port', 'diff', 'serve', 'queue'].every(c => r.out.includes(c)), r.out.slice(0, 200));
}

// 2. csv
{
  const tmp = path.join(os.tmpdir(), `dk-${Date.now()}.csv`);
  fs.writeFileSync(tmp, 'name,age\nAlice,30\nBob,25\n', 'utf8');
  const r = run(['csv', tmp, 'SELECT name WHERE age > 26']);
  check('devkit csv 能查询', r.ok && r.out.includes('Alice'), r.out.slice(0, 150));
  fs.unlinkSync(tmp);
}

// 3. log
{
  const tmp = path.join(os.tmpdir(), `dk-${Date.now()}.log`);
  fs.writeFileSync(tmp, '2026-12-02 09:30:00 ERROR db down\n2026-12-02 09:31:00 INFO ok\n', 'utf8');
  const r = run(['log', tmp, '--level', 'ERROR']);
  check('devkit log 能过滤', r.ok && r.out.includes('db down'), r.out.slice(0, 150));
  fs.unlinkSync(tmp);
}

// 4. port
{
  const r = run(['port', '127.0.0.1', '80-85', '--timeout', '120']);
  check('devkit port 能扫描', r.ok && /开放端口/.test(r.out), r.out.slice(0, 150));
}

// 5. 未知命令
{
  const r = run(['nope']);
  check('未知命令退出非 0', !r.ok, `code=${r.code}`);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
