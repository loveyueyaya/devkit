const crypto = require('node:crypto');

const BASE62 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

// 固定盐（16 字节），用于混淆 ID 防止顺序遍历
const SALT = Buffer.from('s3cr3t-sh0rt-slt');
const CODE_LEN = 7;

/**
 * base62 编码：接受非负安全整数，返回字符串。
 * 用 Math.floor 保证每次除法都是整数，避免浮点余数导致 BASE62[undefined]。
 */
function encode(num) {
  if (typeof num !== 'number' || !Number.isFinite(num) || num < 0 || !Number.isInteger(num)) {
    throw new TypeError('encode 需要一个非负整数');
  }
  if (num === 0) return BASE62[0];
  let n = num;
  let out = '';
  while (n > 0) {
    const rem = n % 62;
    out = BASE62[rem] + out;
    n = Math.floor(n / 62);
  }
  return out;
}

function decode(str) {
  if (typeof str !== 'string' || str.length === 0) {
    throw new TypeError('decode 需要一个非空字符串');
  }
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    const idx = BASE62.indexOf(str[i]);
    if (idx === -1) throw new RangeError('非法 base62 字符: ' + str[i]);
    n = n * 62 + idx;
  }
  return n;
}

/**
 * 把自增 id 映射成一个固定 7 位短码。
 *
 * sha256(salt + id) 取前 6 字节 → 取模到 62^7 空间 → base62 补零到 7 位。
 * 输出恒为 7 位；相邻 id 的码完全无关（不可遍历）；真碰撞时 store 层返回 409，
 * 调用方换下一个 id 重试即可。
 */
function codeFor(id) {
  const h = crypto.createHash('sha256').update(SALT).update(String(id)).digest();
  const v = h.readUIntBE(0, 6);      // 48 位，安全落在 Number 安全整数内
  const SPACE = 62 ** CODE_LEN;
  const raw = encode(v % SPACE);
  return raw.padStart(CODE_LEN, BASE62[0]);
}

let counter = 0;

/** 取下一个短码（进程内自增，碰撞时调用方重试） */
function nextCode() {
  counter += 1;
  return codeFor(counter);
}

function _resetCounter() { counter = 0 }

module.exports = { encode, decode, codeFor, nextCode, _resetCounter, BASE62, CODE_LEN };
