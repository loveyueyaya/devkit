'use strict';

/**
 * csvq — 零依赖 CSV 解析 / 查询 / 序列化（CommonJS，纯函数）。
 *
 * 导出：
 *   parseCsv(text)            -> { headers: string[], rows: string[][] }
 *   parseQuery(q)             -> { columns, where, orderBy, limit }
 *   applyQuery(table, query)  -> string[][]（首行为表头）
 *   toCsv(rows)               -> string
 *   toJson(table, rows)       -> Array<Object>
 *
 * 无 console.log、无 process.exit、无文件 IO、无第三方依赖。
 */

var NUMERIC_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/* ================================================================== */
/* CSV 解析                                                            */
/* ================================================================== */

/**
 * 把 CSV 文本切成记录数组（每条记录是字符串数组）。
 * 处理：BOM、CRLF / LF / CR 换行、双引号包裹、字段内逗号、字段内换行、"" 转义。
 * @param {string} text
 * @returns {string[][]}
 */
function parseCsvRecords(text) {
  var records = [];

  if (typeof text !== 'string' || text.length === 0) {
    return records;
  }

  var src = text;
  if (src.charCodeAt(0) === 0xfeff) {
    src = src.slice(1);
  }

  var record = [];
  var field = '';
  var inQuotes = false;
  var lineHadChars = false;
  var i = 0;
  var len = src.length;

  function flushField() {
    record.push(field);
    field = '';
  }

  function flushRecord() {
    if (lineHadChars || record.length > 1) {
      records.push(record);
    }
    record = [];
    lineHadChars = false;
  }

  while (i < len) {
    var ch = src.charAt(i);

    if (inQuotes) {
      if (ch === '"') {
        if (src.charAt(i + 1) === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      lineHadChars = true;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      lineHadChars = true;
      i += 1;
      continue;
    }

    if (ch === ',') {
      flushField();
      lineHadChars = true;
      i += 1;
      continue;
    }

    if (ch === '\r') {
      flushField();
      flushRecord();
      i += src.charAt(i + 1) === '\n' ? 2 : 1;
      continue;
    }

    if (ch === '\n') {
      flushField();
      flushRecord();
      i += 1;
      continue;
    }

    field += ch;
    lineHadChars = true;
    i += 1;
  }

  // 收尾：最后一行没有以换行符结束时仍要落一条记录
  if (lineHadChars || record.length > 0 || field !== '') {
    flushField();
    flushRecord();
  }

  return records;
}

/**
 * 解析 CSV 文本，首行作为表头；数据行不足列数时补空串。
 * @param {string} text
 * @returns {{ headers: string[], rows: string[][] }}
 */
function parseCsv(text) {
  var records = parseCsvRecords(text);

  if (records.length === 0) {
    return { headers: [], rows: [] };
  }

  var headers = records[0].map(function (name) {
    return String(name).trim();
  });

  var rows = records.slice(1).map(function (record) {
    var row = record.slice();
    while (row.length < headers.length) {
      row.push('');
    }
    return row;
  });

  return { headers: headers, rows: rows };
}

/* ================================================================== */
/* 查询解析                                                            */
/* ================================================================== */

/**
 * 去掉包裹引号，并把数字字面量转成 number。
 * @param {string} raw
 * @returns {string|number}
 */
function normalizeLiteral(raw) {
  var value = String(raw === undefined || raw === null ? '' : raw).trim();

  if (value.length >= 2) {
    var first = value.charAt(0);
    var last = value.charAt(value.length - 1);
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      value = value.slice(1, -1);
    }
  }

  if (NUMERIC_RE.test(value)) {
    return Number(value);
  }

  return value;
}

/**
 * 解析 WHERE 子句，例如 `age > 30`、`name contains 张`、`status != done`。
 * @param {string} clause
 * @returns {{ col: string, op: string, value: (string|number) }|null}
 */
function parseWhereClause(clause) {
  var text = String(clause === undefined || clause === null ? '' : clause).trim();
  if (!text) {
    return null;
  }

  var match = /^([A-Za-z_$][\w$.]*)\s*(>=|<=|!=|<>|==|=|>|<|contains)\s*([\s\S]+)$/i.exec(text);

  if (!match) {
    // 兜底：`col value` 视为等值比较
    var loose = /^([A-Za-z_$][\w$.]*)\s+([\s\S]+)$/.exec(text);
    if (!loose) {
      return null;
    }
    return { col: loose[1], op: '=', value: normalizeLiteral(loose[2]) };
  }

  var op = match[2].toLowerCase();
  if (op === '==') {
    op = '=';
  } else if (op === '<>') {
    op = '!=';
  }

  return { col: match[1], op: op, value: normalizeLiteral(match[3]) };
}

/**
 * 找出顶层（不在引号内）子句关键字的位置。
 * @param {string} text
 * @returns {Array<{ key: string, start: number, end: number }>}
 */
function findClausePositions(text) {
  var positions = [];
  var i = 0;
  var len = text.length;
  var quote = null;

  while (i < len) {
    var ch = text.charAt(i);

    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }

    var atBoundary = i === 0 || /\s/.test(text.charAt(i - 1));
    if (atBoundary) {
      var rest = text.slice(i);
      var m = /^(WHERE|ORDER\s+BY|LIMIT)(?=\s|$)/i.exec(rest);
      if (m) {
        positions.push({
          key: m[1].toUpperCase().replace(/\s+/g, ' '),
          start: i,
          end: i + m[0].length
        });
        i += m[0].length;
        continue;
      }
    }

    i += 1;
  }

  return positions;
}

/**
 * 按逗号拆分选择列（忽略引号内的逗号）。
 * @param {string} text
 * @returns {string[]}
 */
function splitColumnList(text) {
  var parts = [];
  var buf = '';
  var quote = null;
  var i = 0;
  var len = text.length;

  for (; i < len; i += 1) {
    var ch = text.charAt(i);
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        buf += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ',') {
      parts.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  parts.push(buf.trim());

  return parts.filter(function (name) {
    return name !== '';
  });
}

/**
 * 解析查询语句：
 *   `SELECT a,b WHERE c > 30 ORDER BY d DESC LIMIT 5`
 *   `SELECT * WHERE name contains 张`
 *   `SELECT * ORDER BY age LIMIT 10`
 * @param {string} q
 * @returns {{ columns: string[], where: Object|null, orderBy: Object|null, limit: number|null }}
 */
function parseQuery(q) {
  var text = String(q === undefined || q === null ? '' : q).trim();

  var empty = { columns: ['*'], where: null, orderBy: null, limit: null };
  if (!text) {
    return empty;
  }

  // 去掉结尾分号
  text = text.replace(/;\s*$/, '').trim();

  // 去掉 SELECT 前缀（缺失时整段按选择列表处理）
  var sel = /^SELECT\b/i.exec(text);
  if (sel) {
    text = text.slice(sel[0].length).trim();
  }

  var positions = findClausePositions(text);
  var selectText = positions.length > 0 ? text.slice(0, positions[0].start) : text;

  var where = null;
  var orderBy = null;
  var limit = null;

  for (var i = 0; i < positions.length; i += 1) {
    var pos = positions[i];
    var next = i + 1 < positions.length ? positions[i + 1].start : text.length;
    var body = text.slice(pos.end, next).trim();

    if (pos.key === 'WHERE') {
      where = parseWhereClause(body);
    } else if (pos.key === 'ORDER BY') {
      if (body) {
        var desc = false;
        var colText = body;
        var dir = /\s+(ASC|DESC)\s*$/i.exec(body);
        if (dir) {
          desc = dir[1].toUpperCase() === 'DESC';
          colText = body.slice(0, dir.index).trim();
        }
        colText = colText.replace(/^["']|["']$/g, '').trim();
        if (colText) {
          orderBy = { col: colText, desc: desc };
        }
      }
    } else if (pos.key === 'LIMIT') {
      var n = parseInt(body, 10);
      if (!isNaN(n)) {
        limit = n < 0 ? 0 : n;
      }
    }
  }

  var columns = splitColumnList(selectText);

  if (columns.length === 0) {
    columns = ['*'];
  } else if (columns.indexOf('*') !== -1) {
    columns = ['*'];
  }

  return { columns: columns, where: where, orderBy: orderBy, limit: limit };
}

/* ================================================================== */
/* 查询执行                                                            */
/* ================================================================== */

/**
 * 在表头中定位列下标：先精确匹配，再大小写不敏感匹配。
 * @param {string[]} headers
 * @param {string} name
 * @returns {number}
 */
function indexOfHeader(headers, name) {
  if (!Array.isArray(headers) || headers.length === 0) {
    return -1;
  }

  var target = String(name === undefined || name === null ? '' : name).trim();
  if (target === '') {
    return -1;
  }

  var i;
  for (i = 0; i < headers.length; i += 1) {
    if (String(headers[i]).trim() === target) {
      return i;
    }
  }

  var lower = target.toLowerCase();
  for (i = 0; i < headers.length; i += 1) {
    if (String(headers[i]).trim().toLowerCase() === lower) {
      return i;
    }
  }

  return -1;
}

/**
 * 把值转成数字；不是数字则返回 null。
 * @param {*} value
 * @returns {number|null}
 */
function toNumber(value) {
  if (typeof value === 'number') {
    return isFinite(value) ? value : null;
  }
  if (value === undefined || value === null) {
    return null;
  }
  var s = String(value).trim();
  if (s === '' || !NUMERIC_RE.test(s)) {
    return null;
  }
  var n = Number(s);
  return isFinite(n) ? n : null;
}

/**
 * 通用比较：两边都是数字按数值比，否则按字符串（大小写不敏感）比。
 * @param {*} a
 * @param {*} b
 * @returns {number} -1 | 0 | 1
 */
function compareValues(a, b) {
  var na = toNumber(a);
  var nb = toNumber(b);

  if (na !== null && nb !== null) {
    if (na === nb) {
      return 0;
    }
    return na < nb ? -1 : 1;
  }

  var sa = String(a === undefined || a === null ? '' : a);
  var sb = String(b === undefined || b === null ? '' : b);
  var la = sa.toLowerCase();
  var lb = sb.toLowerCase();

  if (la === lb) {
    return 0;
  }
  return la < lb ? -1 : 1;
}

/**
 * 判断一行是否满足 WHERE 条件。
 * @param {string[]} row
 * @param {string[]} headers
 * @param {Object|null} where
 * @returns {boolean}
 */
function matchWhere(row, headers, where) {
  if (!where || !where.col) {
    return true;
  }

  var idx = indexOfHeader(headers, where.col);
  if (idx === -1) {
    // 未知列：不做过滤，避免整表被清空
    return true;
  }

  var cell = row && row[idx] !== undefined && row[idx] !== null ? row[idx] : '';
  var target = where.value;
  var op = where.op;

  if (op === 'contains') {
    return String(cell).toLowerCase().indexOf(String(target).toLowerCase()) !== -1;
  }

  var cmp = compareValues(cell, target);

  switch (op) {
    case '=':
      return cmp === 0;
    case '!=':
      return cmp !== 0;
    case '>':
      return cmp > 0;
    case '<':
      return cmp < 0;
    case '>=':
      return cmp >= 0;
    case '<=':
      return cmp <= 0;
    default:
      return true;
  }
}

/**
 * 执行查询，返回二维数组（首行为表头）。
 * @param {{ headers: string[], rows: string[][] }} table
 * @param {Object|string} query  parseQuery 的结果，或原始查询字符串
 * @returns {string[][]}
 */
function applyQuery(table, query) {
  var t = table || {};
  var headers = Array.isArray(t.headers) ? t.headers.slice() : [];
  var rows = Array.isArray(t.rows) ? t.rows : [];
  var q = typeof query === 'string' ? parseQuery(query) : query || {};

  var columns = Array.isArray(q.columns) ? q.columns : ['*'];

  // 表头缺失时按最宽数据行推断列宽
  if (headers.length === 0 && rows.length > 0) {
    var width = 0;
    for (var w = 0; w < rows.length; w += 1) {
      if (Array.isArray(rows[w]) && rows[w].length > width) {
        width = rows[w].length;
      }
    }
    for (var c = 0; c < width; c += 1) {
      headers.push('col' + (c + 1));
    }
  }

  var wantAll = columns.length === 0 || columns.indexOf('*') !== -1;
  var selected = [];

  if (wantAll) {
    for (var i = 0; i < headers.length; i += 1) {
      selected.push(i);
    }
  } else {
    for (var k = 0; k < columns.length; k += 1) {
      var idx = indexOfHeader(headers, columns[k]);
      if (idx !== -1 && selected.indexOf(idx) === -1) {
        selected.push(idx);
      }
    }
  }

  var outHeaders = selected.map(function (colIndex) {
    return headers[colIndex] === undefined || headers[colIndex] === null
      ? ''
      : String(headers[colIndex]);
  });

  var filtered = rows.filter(function (row) {
    return matchWhere(row, headers, q.where);
  });

  if (q.orderBy && q.orderBy.col) {
    var orderIdx = indexOfHeader(headers, q.orderBy.col);
    if (orderIdx !== -1) {
      var desc = !!q.orderBy.desc;
      filtered.sort(function (r1, r2) {
        var cmp = compareValues(
          r1 && r1[orderIdx] !== undefined ? r1[orderIdx] : '',
          r2 && r2[orderIdx] !== undefined ? r2[orderIdx] : ''
        );
        return desc ? -cmp : cmp;
      });
    }
  }

  if (typeof q.limit === 'number' && isFinite(q.limit) && q.limit >= 0) {
    filtered = filtered.slice(0, q.limit);
  }

  var out = filtered.map(function (row) {
    return selected.map(function (colIndex) {
      var value = row ? row[colIndex] : undefined;
      return value === undefined || value === null ? '' : String(value);
    });
  });

  out.unshift(outHeaders);
  return out;
}

/* ================================================================== */
/* 序列化                                                              */
/* ================================================================== */

/**
 * 按 RFC 4180 转义单个字段。
 * @param {*} value
 * @returns {string}
 */
function escapeField(value) {
  var s = value === undefined || value === null ? '' : String(value);

  if (
    s.indexOf('"') !== -1 ||
    s.indexOf(',') !== -1 ||
    s.indexOf('\n') !== -1 ||
    s.indexOf('\r') !== -1
  ) {
    return '"' + s.split('"').join('""') + '"';
  }

  return s;
}

/**
 * 把二维数组序列化成 CSV 文本（行之间用 \n，字段按需加引号）。
 * @param {string[][]} rows
 * @returns {string}
 */
function toCsv(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return '';
  }

  return rows
    .map(function (row) {
      if (Array.isArray(row)) {
        return row.map(escapeField).join(',');
      }
      return escapeField(row);
    })
    .join('\n');
}

/**
 * 判断某一行是否就是表头行（applyQuery 的输出首行）。
 * @param {*} row
 * @param {string[]} headers
 * @returns {boolean}
 */
function isHeaderRow(row, headers) {
  if (!Array.isArray(row) || row.length !== headers.length) {
    return false;
  }
  for (var i = 0; i < headers.length; i += 1) {
    if (String(row[i]) !== String(headers[i])) {
      return false;
    }
  }
  return true;
}

/**
 * 把数据行转成对象数组；若传入的首行是表头（applyQuery 输出），自动跳过。
 * @param {{ headers: string[], rows: string[][] }} table
 * @param {string[][]} rows
 * @returns {Array<Object>}
 */
function toJson(table, rows) {
  var t = table || {};
  var headers = Array.isArray(t.headers) ? t.headers.slice() : [];
  var data;

  if (Array.isArray(rows)) {
    data = rows.slice();
  } else if (Array.isArray(t.rows)) {
    data = t.rows.slice();
  } else {
    data = [];
  }

  if (data.length > 0 && headers.length > 0 && isHeaderRow(data[0], headers)) {
    data.shift();
  }

  if (headers.length === 0) {
    return [];
  }

  return data.map(function (row) {
    var obj = {};
    for (var i = 0; i < headers.length; i += 1) {
      var key = String(headers[i]);
      if (key === '') {
        key = 'column' + (i + 1);
      }
      var value = Array.isArray(row) ? row[i] : undefined;
      obj[key] = value === undefined || value === null ? '' : value;
    }
    return obj;
  });
}

module.exports = {
  parseCsv: parseCsv,
  parseQuery: parseQuery,
  applyQuery: applyQuery,
  toCsv: toCsv,
  toJson: toJson
};
