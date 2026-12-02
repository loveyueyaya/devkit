'use strict';

const { URL } = require('node:url');

const MAX_BODY = 1024 * 1024; // 1MB

class Context {
  constructor(req, res, app) {
    this.req = req;
    this.res = res;
    this.app = app;
    this.state = {};
    this._params = null;
    this._query = null;
    this._body = undefined;
    this._bodyParsed = false;
    this._headers = {};
  }

  get method() {
    return this.req.method;
  }

  get path() {
    return this.req.url ? this.req.url.split('?')[0] : '/';
  }

  get ip() {
    const xff = this.req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.length) {
      return xff.split(',')[0].trim();
    }
    return this.req.socket && this.req.socket.remoteAddress || '';
  }

  get params() {
    return this._params || (this._params = {});
  }

  set params(v) {
    this._params = v || {};
  }

  get query() {
    if (this._query) return this._query;
    const url = this.req.url || '/';
    const qIndex = url.indexOf('?');
    const out = Object.create(null);
    if (qIndex !== -1) {
      const search = url.slice(qIndex + 1);
      const params = new URLSearchParams(search);
      for (const [k, v] of params.entries()) {
        if (Object.prototype.hasOwnProperty.call(out, k)) {
          const cur = out[k];
          if (Array.isArray(cur)) cur.push(v);
          else out[k] = [cur, v];
        } else {
          out[k] = v;
        }
      }
    }
    this._query = out;
    return out;
  }

  async body() {
    if (this._bodyParsed) return this._body;
    this._bodyParsed = true;
    const method = this.req.method;
    if (method === 'GET' || method === 'HEAD') {
      this._body = {};
      return this._body;
    }
    const raw = await this._readBody();
    if (!raw || raw.length === 0) {
      this._body = {};
      return this._body;
    }
    const ct = (this.req.headers['content-type'] || '').toLowerCase();
    if (ct.includes('application/json')) {
      try {
        this._body = JSON.parse(raw);
      } catch (e) {
        const err = new Error('Invalid JSON body');
        err.status = 400;
        err.statusCode = 400;
        throw err;
      }
    } else if (ct.includes('application/x-www-form-urlencoded')) {
      const out = Object.create(null);
      const params = new URLSearchParams(raw);
      for (const [k, v] of params.entries()) out[k] = v;
      this._body = out;
    } else {
      this._body = raw;
    }
    return this._body;
  }

  _readBody() {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      let done = false;
      const onData = (chunk) => {
        if (done) return;
        total += chunk.length;
        if (total > MAX_BODY) {
          done = true;
          this.req.removeListener('data', onData);
          this.req.removeListener('end', onEnd);
          this.req.removeListener('error', onError);
          const err = new Error('Payload Too Large');
          err.status = 413;
          err.statusCode = 413;
          // 消费剩余数据避免挂起
          this.req.resume();
          reject(err);
          return;
        }
        chunks.push(chunk);
      };
      const onEnd = () => {
        if (done) return;
        done = true;
        resolve(Buffer.concat(chunks).toString('utf8'));
      };
      const onError = (e) => {
        if (done) return;
        done = true;
        reject(e);
      };
      this.req.on('data', onData);
      this.req.on('end', onEnd);
      this.req.on('error', onError);
      const cl = parseInt(this.req.headers['content-length'] || '0', 10);
      if (cl && cl > MAX_BODY) {
        done = true;
        this.req.removeListener('data', onData);
        this.req.removeListener('end', onEnd);
        this.req.removeListener('error', onError);
        this.req.resume();
        const err = new Error('Payload Too Large');
        err.status = 413;
        err.statusCode = 413;
        reject(err);
      }
    });
  }

  status(n) {
    this.res.statusCode = n;
    return this;
  }

  set(header, val) {
    if (header && typeof header === 'object') {
      for (const k of Object.keys(header)) this.set(k, header[k]);
      return this;
    }
    this._headers[String(header).toLowerCase()] = [String(header), String(val)];
    this.res.setHeader(String(header), String(val));
    return this;
  }

  get(header) {
    if (!header) return undefined;
    const lower = String(header).toLowerCase();
    if (this._headers[lower]) return this.res.getHeader ? this.res.getHeader(this._headers[lower][0]) : this._headers[lower][1];
    return this.req.headers[lower];
  }

  cookie(name) {
    const raw = this.req.headers.cookie;
    if (!raw) return undefined;
    const parts = raw.split(';');
    for (const part of parts) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const k = part.slice(0, idx).trim();
      if (k === name) {
        const v = part.slice(idx + 1).trim();
        try {
          return decodeURIComponent(v);
        } catch (e) {
          return v;
        }
      }
    }
    return undefined;
  }

  json(obj) {
    if (!this.res.headersSent) {
      this.res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    const payload = JSON.stringify(obj === undefined ? null : obj);
    this.res.end(payload);
    return this;
  }

  text(str) {
    if (!this.res.headersSent) {
      const ct = this.res.getHeader('Content-Type');
      if (!ct) this.res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    }
    this.res.end(str === undefined ? '' : String(str));
    return this;
  }

  redirect(url, status) {
    this.res.statusCode = status || 302;
    this.res.setHeader('Location', url);
    this.res.end();
    return this;
  }
}

module.exports = { Context, MAX_BODY };
