#!/usr/bin/env node
/**
 * sustain/probe.mjs — 在 GitHub Actions 上跑的只读探针
 *
 * 不接触任何凭证。只检查：
 *   1. 公网可达性（哪些服务能连）
 *   2. 区块链 RPC 是否可用（用于查钱包余额）
 *   3. 本 runner 的资源
 *
 * 这是"把自养搬到免费算力"的第一块：让 Actions 每小时记录一次外部环境状态，
 * 不依赖本地机器开机。
 */
import fs from 'node:fs'
import path from 'node:path'

const OUT_DIR = path.join(process.cwd(), 'sustain', 'records')
fs.mkdirSync(OUT_DIR, { recursive: true })

const results = []

async function probe(name, url, opts = {}) {
  const t0 = Date.now()
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15000), ...opts })
    const ms = Date.now() - t0
    let brief = ''
    try {
      const t = await r.text()
      brief = t.slice(0, 120)
    } catch { }
    results.push({ name, url, status: r.status, ms, ok: r.ok, brief })
    return { ok: r.ok, status: r.status, brief }
  } catch (e) {
    const ms = Date.now() - t0
    results.push({ name, url, status: 0, ms, ok: false, err: e.message })
    return { ok: false, err: e.message }
  }
}

// === 1. 区块链 RPC（用于查钱包）===
console.log('=== Blockchain RPC ===')
const wallet = '0xe746a5750d508c8dc90151cc1de0543ebc9b0e71'
const rpcs = [
  ['Ankr', 'https://rpc.ankr.com/eth'],
  ['PublicNode', 'https://ethereum-rpc.publicnode.com'],
  ['Cloudflare', 'https://cloudflare-eth.com'],
]
let balance = null
for (const [name, url] of rpcs) {
  const r = await probe(`rpc-${name}`, url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [wallet, 'latest'] }),
  })
  console.log(`  ${name.padEnd(14)} ${r.ok ? 'OK' : 'FAIL'} ${r.status || r.err || ''}`)
  if (r.ok && r.brief) {
    try {
      const j = JSON.parse(r.brief)
      if (j.result) {
        const wei = BigInt(j.result)
        balance = Number(wei) / 1e18
        console.log(`     余额: ${balance} ETH`)
        break
      }
    } catch { }
  }
}

// === 2. 模型网关可达性（不调模型，只探测）===
console.log('\n=== Model gateway ===')
for (const [name, url] of [
  ['workbuddy.cn', 'https://www.workbuddy.cn/'],
  ['workbuddy.ai', 'https://www.workbuddy.ai/'],
]) {
  const r = await probe(name, url)
  console.log(`  ${name.padEnd(14)} ${r.ok ? 'OK' : 'FAIL'} ${r.status || r.err || ''}`)
}

// === 3. 悬赏平台 ===
console.log('\n=== Bounty platforms ===')
for (const [name, url] of [
  ['github-api', 'https://api.github.com/rate_limit'],
  ['sherlock', 'https://mainnet-contest.sherlock.xyz/contests?status=RUNNING'],
  ['algora', 'https://algora.io/api/trpc/bounty.list'],
]) {
  const r = await probe(name, url)
  console.log(`  ${name.padEnd(14)} ${r.ok ? 'OK' : 'FAIL'} ${r.status || r.err || ''}`)
}

// === 4. 汇总 ===
const summary = {
  at: new Date().toISOString(),
  runner: {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    cpus: (await import('node:os')).cpus().length,
    memGB: Number(((await import('node:os')).totalmem() / 1e9).toFixed(1)),
  },
  wallet: { address: wallet, ethBalance: balance },
  probes: results,
  ok: results.filter(r => r.ok).length,
  fail: results.filter(r => !r.ok).length,
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const file = path.join(OUT_DIR, `probe-${stamp}.json`)
fs.writeFileSync(file, JSON.stringify(summary, null, 2), 'utf8')

console.log(`\n=== 汇总 ===`)
console.log(`  成功 ${summary.ok} / 失败 ${summary.fail}`)
console.log(`  钱包余额: ${balance === null ? '未知' : balance + ' ETH'}`)
console.log(`  -> ${file}`)

// 如果有余额，醒目提示
if (balance && balance > 0) {
  console.log(`\n🎉 钱包有余额: ${balance} ETH !!!`)
  fs.writeFileSync(path.join(OUT_DIR, 'BALANCE_FOUND.txt'),
    `钱包 ${wallet} 有 ${balance} ETH @ ${new Date().toISOString()}\n`, 'utf8')
}
