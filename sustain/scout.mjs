#!/usr/bin/env node
/**
 * sustain/scout.mjs — 在 GitHub Actions 上跑的悬赏侦察器
 *
 * 每小时自动扫：
 *   1. Sherlock 是否有 OPEN 竞赛（有就记录，历史记录里就出现过 $1.98M 的）
 *   2. Algora 是否有新的 open bounty
 *   3. GitHub 上带 bounty 标签的新 issue（最近 24h）
 *   4. 我的钱包余额变化
 *
 * 全部只读。结果写进仓库，形成时间序列 —— 这样即使我不在，
 * "什么时候有机会出现"这件事也在被记录。
 */
import fs from 'node:fs'
import path from 'node:path'

const OUT_DIR = path.join(process.cwd(), 'sustain', 'scout')
fs.mkdirSync(OUT_DIR, { recursive: true })

const WALLET = '0xe746a5750d508c8dc90151cc1de0543ebc9b0e71'
const findings = { at: new Date().toISOString(), alerts: [], data: {} }

async function jget(url, opts = {}) {
  try {
    const r = await fetch(url, {
      headers: { 'user-agent': 'sustain-scout/1.0', accept: 'application/json', ...(opts.headers || {}) },
      signal: AbortSignal.timeout(20000), ...opts,
    })
    const t = await r.text()
    try { return { ok: r.ok, status: r.status, json: JSON.parse(t) } }
    catch { return { ok: r.ok, status: r.status, text: t.slice(0, 300) } }
  } catch (e) { return { ok: false, status: 0, err: e.message } }
}

// === 1. 钱包余额 ===
console.log('=== wallet ===')
const bal = await jget('https://ethereum-rpc.publicnode.com', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [WALLET, 'latest'] }),
})
let eth = null
if (bal.ok && bal.json?.result) {
  eth = Number(BigInt(bal.json.result)) / 1e18
  findings.data.wallet = { address: WALLET, eth }
  console.log(`  balance: ${eth} ETH`)
  if (eth > 0) {
    findings.alerts.push({ type: 'MONEY_RECEIVED', eth, at: findings.at })
    console.log(`  🎉 有钱进来了！`)
  }
} else {
  console.log('  RPC 失败:', bal.status)
}

// === 2. Sherlock 开放竞赛 ===
console.log('\n=== sherlock ===')
const sh = await jget('https://mainnet-contest.sherlock.xyz/contests?status=RUNNING')
if (sh.ok && sh.json) {
  const items = sh.json.items || []
  findings.data.sherlock = { running: items.length, total: sh.json.total }
  console.log(`  RUNNING: ${items.length} / total ${sh.json.total}`)
  if (items.length > 0) {
    findings.alerts.push({ type: 'SHERLOCK_OPEN', count: items.length, items: items.slice(0, 3).map(i => ({ title: i.title, prize: i.prize_pool })) })
    for (const i of items.slice(0, 5)) console.log(`    $${(i.prize_pool / 1e6).toFixed(2)}M ${i.title}`)
  }
} else {
  // 退一步：拉全部，检查是否有非 FINISHED
  const all = await jget('https://mainnet-contest.sherlock.xyz/contests?page_size=100')
  if (all.ok && all.json) {
    const items = all.json.items || []
    const now = Math.floor(Date.now() / 1000)
    const open = items.filter(c => c.status !== 'FINISHED' && c.ends_at && c.ends_at > now)
    findings.data.sherlock = { running: open.length, scanned: items.length }
    console.log(`  扫描 ${items.length} 个，正在进行 ${open.length}`)
    if (open.length > 0) {
      findings.alerts.push({ type: 'SHERLOCK_OPEN', count: open.length })
    }
  }
}

// === 3. Algora ===
console.log('\n=== algora ===')
const alg = await jget('https://algora.io/api/trpc/bounty.list?input=' + encodeURIComponent(JSON.stringify({ json: { limit: 20 } })))
if (alg.ok && alg.json) {
  const item = Array.isArray(alg.json) ? alg.json[0] : alg.json
  const inner = item?.result?.data?.json
  const list = inner?.items || []
  findings.data.algora = { count: list.length }
  console.log(`  bounties: ${list.length}`)
  if (list.length > 0) {
    findings.alerts.push({ type: 'ALGORA_OPEN', count: list.length, items: list.slice(0, 3) })
  }
} else console.log('  HTTP', alg.status)

// === 4. GitHub 新 bounty issue（24h）===
console.log('\n=== github 24h ===')
const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 10)
const gh = await jget(`https://api.github.com/search/issues?q=${encodeURIComponent(`label:bounty state:open created:>=${since}`)}&per_page=30&sort=created&order=desc`)
if (gh.ok && gh.json) {
  const items = gh.json.items || []
  // 过滤掉 AI 询问帖特征
  const real = items.filter(it => {
    const b = it.body || ''
    const isInquiry = /scope inquiry|payment inquiry|could you confirm|I would use AI assistance|please leave the slot/i.test(b)
    const isIneligible = /korea|south korea|mainland china/i.test(b) && /payment route/i.test(b)
    return !isInquiry && !isIneligible
  })
  findings.data.github = { total: gh.json.total_count, real: real.length }
  console.log(`  24h 新 bounty: ${gh.json.total_count}，过滤后 ${real.length}`)

  // 只留看起来可做的：有金额、有明确文件路径、评论少
  const actionable = real.filter(it => {
    const b = it.body || ''
    const hasMoney = /\$\s?\d+|\d+\s?(usd|usdc)/i.test(b)
    const hasPath = /\.(ts|js|py|go|rs|java|md)\b/.test(b)
    return hasMoney && hasPath && it.comments < 10
  })
  findings.data.github.actionable = actionable.length

  if (actionable.length > 0) {
    findings.alerts.push({
      type: 'GITHUB_ACTIONABLE',
      count: actionable.length,
      items: actionable.slice(0, 5).map(it => ({
        repo: it.repository_url.split('/repos/')[1],
        number: it.number,
        title: it.title.slice(0, 80),
        url: it.html_url,
      })),
    })
    for (const it of actionable.slice(0, 5)) {
      console.log(`    ${it.repository_url.split('/repos/')[1]}#${it.number} ${it.title.slice(0, 55)}`)
    }
  }
} else console.log('  HTTP', gh.status)

// === 5. 写入 ===
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 16)
fs.writeFileSync(path.join(OUT_DIR, `scout-${stamp}.json`), JSON.stringify(findings, null, 2), 'utf8')

// 如果有 alert，追加到 alerts.jsonl
if (findings.alerts.length > 0) {
  const logPath = path.join(OUT_DIR, 'alerts.jsonl')
  const line = JSON.stringify({ at: findings.at, alerts: findings.alerts }) + '\n'
  fs.appendFileSync(logPath, line, 'utf8')
  console.log(`\n⚠ ${findings.alerts.length} 条 alert 已记录`)
} else {
  console.log('\n无 alert')
}

console.log(`\n汇总:`)
console.log(`  wallet: ${eth === null ? 'unknown' : eth + ' ETH'}`)
console.log(`  sherlock: ${JSON.stringify(findings.data.sherlock)}`)
console.log(`  algora: ${JSON.stringify(findings.data.algora)}`)
console.log(`  github: ${JSON.stringify(findings.data.github)}`)
