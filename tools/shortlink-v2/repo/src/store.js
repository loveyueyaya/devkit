const fs = require('node:fs');
const path = require('node:path');

const DB_PATH = process.env.DB_PATH || path.join(process.cwd(), 'data', 'links.jsonl');
const ENSURE_DIR = path.dirname(DB_PATH);

function ensureDir() {
  if (!fs.existsSync(ENSURE_DIR)) {
    fs.mkdirSync(ENSURE_DIR, { recursive: true });
  }
}

function loadFromDisk() {
  ensureDir();
  const map = new Map();
  if (!fs.existsSync(DB_PATH)) return map;
  const raw = fs.readFileSync(DB_PATH, 'utf8');
  const lines = raw.split('\n');
  for (const line of lines) {
    if (!line.trim()) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch (e) {
      continue;
    }
    if (!rec || typeof rec.code !== 'string') continue;
    if (rec.op === 'create') {
      map.set(rec.code, {
        code: rec.code,
        url: rec.url,
        clicks: 0,
        createdAt: rec.createdAt,
        deleted: false,
      });
    } else if (rec.op === 'incr') {
      const item = map.get(rec.code);
      if (item) item.clicks += 1;
    } else if (rec.op === 'del') {
      const item = map.get(rec.code);
      if (item) item.deleted = true;
    }
  }
  return map;
}

const db = loadFromDisk();

function append(record) {
  ensureDir();
  fs.appendFileSync(DB_PATH, JSON.stringify(record) + '\n');
}

function create({ code, url }) {
  if (db.has(code)) return { ok: false, reason: 'exists' };
  const createdAt = new Date().toISOString();
  db.set(code, { code, url, clicks: 0, createdAt, deleted: false });
  append({ op: 'create', code, url, createdAt });
  return { ok: true, code, url, shortUrl: null, createdAt };
}

function get(code) {
  const item = db.get(code);
  if (!item || item.deleted) return null;
  return { code: item.code, url: item.url, clicks: item.clicks, createdAt: item.createdAt };
}

function incr(code) {
  const item = db.get(code);
  if (!item || item.deleted) return null;
  item.clicks += 1;
  append({ op: 'incr', code });
  return { code: item.code, url: item.url, clicks: item.clicks, createdAt: item.createdAt };
}

function del(code) {
  const item = db.get(code);
  if (!item || item.deleted) return false;
  item.deleted = true;
  append({ op: 'del', code });
  return true;
}

function stats(code) {
  return get(code);
}

function count() {
  let n = 0;
  for (const item of db.values()) {
    if (!item.deleted) n += 1;
  }
  return n;
}

module.exports = { create, get, incr, del, stats, count, DB_PATH };
