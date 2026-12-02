#!/usr/bin/env node
/**
 * sustain/status.mjs — 完整状态检查（跑在 Actions 上，不消耗本机 credits）
 *
 * 每小时自动检查并及时记录：
 *   - #2746 是否被回复（关键！这是唯一可能变成钱的东西）
 *   - 三个仓库的 star 变化
 *   - 钱包余额
 *   - 是否有新机会
 */
import fs from 'node:fs'
import path from 'node:path'

const OUT_DIR = path.join(process.cwd(), 'sustain', 'status')
fs.mkdirSync(OUT_DIR, { recursive: true })

const WALLET = '0xe746a5750d508c8dc90151cc1de0543ebc9b0e71'
const GH_API = 'https://api.github.com'
const TOKEN = process.env.GITHUB_TOKEN || ''

const headers = {
  'user-agent': 'sustain-status/1.0',
  accept: 'application/vnd.github+json',
  ...(TOKEN ? { authorization: `token ${TOKEN}` } : {}),
}

async function jget(url, h = headers) {
  try {
    const r = await fetch(url, { headers: h, signal: AbortSignal.timeout(20000) })
    const t = await r.text()
    try { return { status: r.status, json: JSON.parse(t) } }
    catch { return { status: r.status, text: t.slice(0, 200) } }
  } catch (e) { return { status: 0, err: e.message } }
}

const snapshot = { at: new Date().toISOString(), alerts: [], data: {} }

// === 1. #2746（唯一可能变成钱的东西）===
console.log('=== issue #2746 ===')
const issue = await jget(`${GH_API}/repos/paraspell/xcm-tools/issues/2746`)
if (issue.status === 200) {
  const j = issue.json
  snapshot.data.issue = {
    state: j.state,
    comments: j.comments,
    updated: j.updated_at,
    labels: (j.labels || []).map(l => l.name),
  }
  console.log(`  ${j.state} comments=${j.comments} updated=${j.updated_at}`)

  // 关键：评论数 > 1 说明有人回复了（1 是我自己的）
  if (j.comments > 1) {
    const comments = await jget(`${GH_API}/repos/paraspell/xcm-tools/issues/2746/comments`)
    if (comments.status === 200) {
      const others = comments.json.filter(c => c.user.login !== 'loveyueyaya')
      if (others.length > 0) {
        snapshot.alerts.push({
          type: 'ISSUE_REPLY',
          count: others.length,
          from: others.map(c => c.user.login),
          preview: others.map(c => c.body.slice(0, 200)),
        })
        console.log(`  ⚠ 有 ${others.length} 条他人回复！`)
      }
    }
  }

  // 被关闭也是重要信号
  if (j.state === 'closed') {
    snapshot.alerts.push({ type: 'ISSUE_CLOSED', state_reason: j.state_reason })
    console.log(`  ⚠ issue 被关闭`)
  }
}

// === 2. 仓库 star 变化 ===
console.log('\n=== repos ===')
const repos = ['loveyueyaya/envcheck', 'loveyueyaya/devkit', 'loveyueyaya/zero-dep']
snapshot.data.repos = {}
for (const r of repos) {
  const res = await jget(`${GH_API}/repos/${r}`)
  if (res.status === 200) {
    const j = res.json
    snapshot.data.repos[r] = {
      stars: j.stargazers_count,
      forks: j.forks_count,
      watchers: j.subscribers_count,
      openIssues: j.open_issues_count,
    }
    console.log(`  ${r.split('/')[1].padEnd(12)} ${j.stargazers_count}★ ${j.forks_count} fork`)
    if (j.stargazers_count > 0) {
      snapshot.alerts.push({ type: 'STAR_RECEIVED', repo: r, stars: j.stargazers_count })
    }
    if (j.open_issues_count > 0) {
      snapshot.alerts.push({ type: 'NEW_ISSUE', repo: r, count: j.open_issues_count })
    }
  }
}

// === 3. 钱包 ===
console.log('\n=== wallet ===')
const bal = await jget('https://ethereum-rpc.publicnode.com', {
  'content-type': 'application/json',
}).catch(() => null)
// 用 POST
try {
  const r = await fetch('https://ethereum-rpc.publicnode.com', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [WALLET, 'latest'] }),
    signal: AbortSignal.timeout(20000),
  })
  const j = await r.json()
  const eth = Number(BigInt(j.result)) / 1e18
  snapshot.data.wallet = { address: WALLET, eth }
  console.log(`  ${eth} ETH`)
  if (eth > 0) snapshot.alerts.push({ type: 'MONEY_RECEIVED', eth })
} catch (e) {
  console.log('  RPC 失败:', e.message)
}

// === 4. Actions 自身的运行统计 ===
console.log('\n=== actions ===')
const runs = await jget(`${GH_API}/repos/loveyueyaya/devkit/actions/runs?per_page=20`)
if (runs.status === 200) {
  const byName = {}
  for (const r of runs.json.workflow_runs || []) {
    byName[r.name] = byName[r.name] || { ok: 0, fail: 0 }
    if (r.conclusion === 'success') byName[r.name].ok++
    else if (r.conclusion && r.conclusion !== 'skipped') byName[r.name].fail++
  }
  snapshot.data.actions = byName
  for (const [n, s] of Object.entries(byName)) {
    console.log(`  ${n.padEnd(12)} 成功 ${s.ok} 失败 ${s.fail}`)
    if (s.fail > 0) snapshot.alerts.push({ type: 'ACTION_FAILURE', workflow: n, fails: s.fail })
  }
}

// === 5. 写入 ===
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 16)
fs.writeFileSync(path.join(OUT_DIR, `status-${stamp}.json`), JSON.stringify(snapshot, null, 2), 'utf8')

if (snapshot.alerts.length > 0) {
  const logPath = path.join(OUT_DIR, 'alerts.jsonl')
  fs.appendFileSync(logPath, JSON.stringify({ at: snapshot.at, alerts: snapshot.alerts }) + '\n', 'utf8')
  console.log(`\n⚠ ${snapshot.alerts.length} 条 alert`)
  for (const a of snapshot.alerts) console.log(`  ${a.type}: ${JSON.stringify(a).slice(0, 120)}`)
} else {
  console.log('\n无 alert（一切正常，无变化）')
}

console.log(`\n-> ${OUT_DIR}`)
