'use strict';

const fs = require('node:fs');
const path = require('node:path');

const LEVELS = ['ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE'];

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
};

const ISO_RE = /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})?/;

const CLF_RE = /\[(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})\s*([+-]\d{4})?\]/;

const EPOCH_RE = /(?:^|[^\d])(\d{10}|\d{13})(?:[^\d]|$)/;

const LEVEL_RE = new RegExp('\\b(' + LEVELS.join('|') + ')\\b', 'i');

const LEVEL_ALIASES = {
  ERR: 'ERROR',
  ERRO: 'ERROR',
  FATAL: 'ERROR',
  CRIT: 'ERROR',
  CRITICAL: 'ERROR',
  SEVERE: 'ERROR',
  WARNING: 'WARN',
  WRN: 'WARN',
  INFORMATION: 'INFO',
  NOTICE: 'INFO',
  INFORMATIONAL: 'INFO',
  DBG: 'DEBUG',
  VERBOSE: 'TRACE'
};

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

function offsetToMinutes(offset) {
  if (!offset || offset === 'Z' || offset === 'z') return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(offset);
  if (!m) return 0;
  const sign = m[1] === '-' ? -1 : 1;
  return sign * (parseInt(m[2], 10) * 60 + parseInt(m[3], 10));
}

function buildTs(year, month, day, hour, minute, second, ms, offsetMinutes) {
  const utc = Date.UTC(year, month, day, hour, minute, second, ms || 0);
  if (Number.isNaN(utc)) return null;
  return utc - (offsetMinutes || 0) * 60000;
}

function parseIsoLike(line) {
  const m = ISO_RE.exec(line);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10) - 1;
  const day = parseInt(m[3], 10);
  const hour = parseInt(m[4], 10);
  const minute = parseInt(m[5], 10);
  const second = parseInt(m[6], 10);
  let ms = 0;
  if (m[7]) {
    const frac = m[7];
    const trimmed = (frac + '000').slice(0, 3);
    ms = parseInt(trimmed, 10);
  }
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59 || second > 60) return null;
  const offsetMinutes = offsetToMinutes(m[8]);
  return buildTs(year, month, day, hour, minute, second, ms, offsetMinutes);
}

function parseClf(line) {
  const m = CLF_RE.exec(line);
  if (!m) return null;
  const day = parseInt(m[1], 10);
  const monKey = m[2].toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(MONTHS, monKey)) return null;
  const month = MONTHS[monKey];
  const year = parseInt(m[3], 10);
  const hour = parseInt(m[4], 10);
  const minute = parseInt(m[5], 10);
  const second = parseInt(m[6], 10);
  if (day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) return null;
  let offsetMinutes = 0;
  if (m[7]) {
    const raw = m[7];
    const sign = raw.charAt(0) === '-' ? -1 : 1;
    offsetMinutes = sign * (parseInt(raw.slice(1, 3), 10) * 60 + parseInt(raw.slice(3, 5), 10));
  }
  return buildTs(year, month, day, hour, minute, second, 0, offsetMinutes);
}

function parseEpoch(line) {
  const m = EPOCH_RE.exec(line);
  if (!m) return null;
  const digits = m[1];
  let value = parseInt(digits, 10);
  if (!Number.isFinite(value)) return null;
  if (digits.length === 10) value = value * 1000;
  if (digits.length === 13) {
    if (value < 1000000000000) return null;
  } else if (digits.length === 10) {
    if (value < 100000000000) return null;
  }
  if (!Number.isFinite(value)) return null;
  return value;
}

function detectTs(line) {
  const iso = parseIsoLike(line);
  if (iso !== null) return iso;
  const clf = parseClf(line);
  if (clf !== null) return clf;
  const epoch = parseEpoch(line);
  if (epoch !== null) return epoch;
  return null;
}

function normalizeLevel(token) {
  if (!token) return null;
  const upper = String(token).toUpperCase();
  if (LEVELS.indexOf(upper) !== -1) return upper;
  if (Object.prototype.hasOwnProperty.call(LEVEL_ALIASES, upper)) {
    return LEVEL_ALIASES[upper];
  }
  return null;
}

function detectLevel(line) {
  const m = LEVEL_RE.exec(line);
  if (m) {
    const normalized = normalizeLevel(m[1]);
    if (normalized) return normalized;
  }
  const tokenRe = /(?:^|[^A-Za-z])(ERR|ERRO|FATAL|CRIT|CRITICAL|SEVERE|WARNING|WRN|INFORMATION|NOTICE|INFORMATIONAL|DBG|VERBOSE)(?:[^A-Za-z]|$)/i;
  const m2 = tokenRe.exec(line);
  if (m2) {
    const normalized = normalizeLevel(m2[1]);
    if (normalized) return normalized;
  }
  return null;
}

function stripTsAndLevel(line, tsMatchText, levelMatchText) {
  let out = line;
  if (tsMatchText) {
    const idx = out.indexOf(tsMatchText);
    if (idx !== -1) {
      out = out.slice(0, idx) + ' ' + out.slice(idx + tsMatchText.length);
    }
  }
  if (levelMatchText) {
    const re = new RegExp('(^|[^A-Za-z])' + levelMatchText + '([^A-Za-z]|$)', 'i');
    out = out.replace(re, ' ');
  }
  return out;
}

function cleanMsg(text) {
  let out = String(text == null ? '' : text);
  out = out.replace(/^[\s\-|:;,>\]\[\)\(]+/, '');
  out = out.replace(/[\s\-|:;,>\[]+$/, '');
  out = out.replace(/[ \t]+/g, ' ');
  return out.trim();
}

function findTsMatch(line) {
  const iso = ISO_RE.exec(line);
  if (iso) {
    const parsed = parseIsoLike(line);
    if (parsed !== null) return { text: iso[0], ts: parsed };
  }
  const clf = CLF_RE.exec(line);
  if (clf) {
    const parsed = parseClf(line);
    if (parsed !== null) return { text: clf[0], ts: parsed };
  }
  const epoch = EPOCH_RE.exec(line);
  if (epoch) {
    const parsed = parseEpoch(line);
    if (parsed !== null) return { text: epoch[1], ts: parsed };
  }
  return null;
}

function findLevelMatch(line) {
  const m = LEVEL_RE.exec(line);
  if (m) {
    const normalized = normalizeLevel(m[1]);
    if (normalized) return { text: m[1], level: normalized };
  }
  return null;
}

function parseLine(line) {
  if (typeof line !== 'string') {
    const raw = line == null ? '' : String(line);
    return { ts: null, level: null, msg: raw, raw: raw };
  }
  const raw = line;
  let ts = null;
  let level = null;
  let msg = raw;

  try {
    const tsMatch = findTsMatch(raw);
    if (tsMatch) ts = tsMatch.ts;
    const levelMatch = findLevelMatch(raw);
    if (levelMatch) level = levelMatch.level;

    let rest = raw;
    if (tsMatch) {
      const idx = rest.indexOf(tsMatch.text);
      if (idx !== -1) {
        rest = rest.slice(0, idx) + ' ' + rest.slice(idx + tsMatch.text.length);
      }
    }
    if (levelMatch) {
      const idx = rest.indexOf(levelMatch.text);
      if (idx !== -1) {
        rest = rest.slice(0, idx) + ' ' + rest.slice(idx + levelMatch.text.length);
      }
    }
    msg = cleanMsg(rest);
    if (msg === '') msg = cleanMsg(raw);
  } catch (err) {
    return { ts: null, level: null, msg: raw, raw: raw };
  }

  return { ts: ts, level: level, msg: msg, raw: raw };
}

function toArray(lines) {
  if (Array.isArray(lines)) return lines;
  if (lines && typeof lines[Symbol.iterator] === 'function' && typeof lines !== 'string') {
    try {
      return Array.from(lines);
    } catch (err) {
      return [];
    }
  }
  if (typeof lines === 'string') return lines.split(/\r?\n/);
  return [];
}

function asTimestamp(value) {
  if (value == null) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return value;
  }
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isNaN(t) ? null : t;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (!Number.isFinite(num)) return null;
      return Math.abs(num) < 1e11 ? Math.round(num * 1000) : Math.round(num);
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

function filterLines(lines, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const src = toArray(lines);
  const out = [];

  let levelFilter = null;
  if (opts.level != null) {
    if (Array.isArray(opts.level)) {
      const set = opts.level.map(function (l) {
        return normalizeLevel(l) || String(l).toUpperCase();
      });
      levelFilter = set;
    } else {
      const single = normalizeLevel(opts.level) || String(opts.level).toUpperCase();
      levelFilter = [single];
    }
  }

  const since = asTimestamp(opts.since);
  const until = asTimestamp(opts.until);

  let contains = null;
  if (opts.contains != null) contains = String(opts.contains);
  if (Array.isArray(opts.contains)) contains = opts.contains.map(String);

  let regex = null;
  if (opts.regex != null) {
    if (opts.regex instanceof RegExp) {
      regex = opts.regex;
    } else {
      try {
        regex = new RegExp(String(opts.regex));
      } catch (err) {
        regex = null;
      }
    }
  }

  for (let i = 0; i < src.length; i++) {
    let entry;
    const item = src[i];
    if (item && typeof item === 'object' && Object.prototype.hasOwnProperty.call(item, 'raw') && Object.prototype.hasOwnProperty.call(item, 'msg')) {
      entry = item;
    } else {
      entry = parseLine(typeof item === 'string' ? item : String(item));
    }

    if (levelFilter) {
      const entryLevel = entry.level == null ? null : String(entry.level).toUpperCase();
      if (entryLevel == null) continue;
      if (levelFilter.indexOf(entryLevel) === -1) continue;
    }

    if (since != null || until != null) {
      if (entry.ts == null) continue;
      if (since != null && entry.ts < since) continue;
      if (until != null && entry.ts > until) continue;
    }

    if (contains) {
      const haystack = (entry.raw != null ? String(entry.raw) : '') + '\n' + (entry.msg != null ? String(entry.msg) : '');
      if (Array.isArray(contains)) {
        let all = true;
        for (let c = 0; c < contains.length; c++) {
          if (haystack.indexOf(contains[c]) === -1) {
            all = false;
            break;
          }
        }
        if (!all) continue;
      } else if (haystack.indexOf(contains) === -1) {
        continue;
      }
    }

    if (regex) {
      regex.lastIndex = 0;
      const target = entry.raw != null ? String(entry.raw) : String(entry.msg == null ? '' : entry.msg);
      if (!regex.test(target)) continue;
    }

    out.push(item);
  }

  return out;
}

function hourKey(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return (
    d.getUTCFullYear() +
    '-' +
    pad2(d.getUTCMonth() + 1) +
    '-' +
    pad2(d.getUTCDate()) +
    'T' +
    pad2(d.getUTCHours())
  );
}

function aggregate(lines) {
  const src = toArray(lines);
  const byLevel = {};
  const byHour = {};
  let total = 0;
  let firstTs = null;
  let lastTs = null;

  for (let i = 0; i < src.length; i++) {
    const item = src[i];
    let entry;
    if (item && typeof item === 'object' && Object.prototype.hasOwnProperty.call(item, 'msg')) {
      entry = item;
    } else {
      entry = parseLine(typeof item === 'string' ? item : String(item));
    }

    total += 1;

    if (entry.level != null) {
      const key = String(entry.level).toUpperCase();
      if (Object.prototype.hasOwnProperty.call(byLevel, key)) {
        byLevel[key] += 1;
      } else {
        byLevel[key] = 1;
      }
    }

    if (entry.ts != null && Number.isFinite(entry.ts)) {
      const key = hourKey(entry.ts);
      if (key) {
        if (Object.prototype.hasOwnProperty.call(byHour, key)) {
          byHour[key] += 1;
        } else {
          byHour[key] = 1;
        }
      }
      if (firstTs == null || entry.ts < firstTs) firstTs = entry.ts;
      if (lastTs == null || entry.ts > lastTs) lastTs = entry.ts;
    }
  }

  return { total: total, byLevel: byLevel, byHour: byHour, firstTs: firstTs, lastTs: lastTs };
}

function topN(map, n) {
  const entries = [];
  if (map && typeof map === 'object') {
    const keys = Array.isArray(map) ? map.map(function (_, i) { return String(i); }) : Object.keys(map);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const value = Array.isArray(map) ? map[Number(key)] : map[key];
      const num = typeof value === 'number' ? value : Number(value);
      entries.push([key, Number.isFinite(num) ? num : 0]);
    }
  }
  entries.sort(function (a, b) {
    if (b[1] !== a[1]) return b[1] - a[1];
    return String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0;
  });
  let limit = typeof n === 'number' && Number.isFinite(n) ? Math.floor(n) : entries.length;
  if (limit < 0) limit = 0;
  return entries.slice(0, limit);
}

function readFileLines(filePath, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const encoding = opts.encoding || 'utf8';
  const abs = path.resolve(String(filePath));
  const text = fs.readFileSync(abs, encoding);
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

module.exports = {
  parseLine: parseLine,
  filterLines: filterLines,
  aggregate: aggregate,
  topN: topN,
  readFileLines: readFileLines
};
