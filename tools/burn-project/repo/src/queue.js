'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const STATES = ['pending', 'running', 'done', 'failed'];

function now() {
  return Date.now();
}

function newId() {
  const t = now().toString(36).padStart(9, '0');
  const r = crypto.randomBytes(8).toString('hex');
  return `${t}-${r}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class TaskQueue {
  constructor({ dir, concurrency = 1, maxRetries = 3, retryBaseDelay = 100, pollInterval = 200 } = {}) {
    if (!dir || typeof dir !== 'string') {
      throw new TypeError('TaskQueue: dir is required and must be a string');
    }
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new TypeError('TaskQueue: concurrency must be a positive integer');
    }
    if (!Number.isInteger(maxRetries) || maxRetries < 0) {
      throw new TypeError('TaskQueue: maxRetries must be a non-negative integer');
    }
    this.dir = path.resolve(dir);
    this.concurrency = concurrency;
    this.maxRetries = maxRetries;
    this.retryBaseDelay = retryBaseDelay;
    this.pollInterval = pollInterval;

    this.paths = {
      pending: path.join(this.dir, 'pending'),
      running: path.join(this.dir, 'running'),
      done: path.join(this.dir, 'done'),
      failed: path.join(this.dir, 'failed'),
    };

    this._handler = null;
    this._active = 0;
    this._loopTimer = null;
    this._running = false;
    this._shuttingDown = false;
    this._inflight = new Set();
    this._loopBusy = false;
  }

  async init() {
    for (const state of STATES) {
      await fsp.mkdir(this.paths[state], { recursive: true });
    }
    await this._recover();
    return this;
  }

  async _recover() {
    let names;
    try {
      names = await fsp.readdir(this.paths.running);
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    for (const name of names) {
      if (!name.endsWith('.json')) {
        await this._safeUnlink(path.join(this.paths.running, name));
        continue;
      }
      const from = path.join(this.paths.running, name);
      const to = path.join(this.paths.pending, name);
      try {
        await fsp.rename(from, to);
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        if (err.code === 'EEXIST' || err.code === 'EPERM' || err.code === 'EXDEV') {
          try {
            const data = await fsp.readFile(from, 'utf8');
            await this._atomicWrite(to, data);
            await this._safeUnlink(from);
          } catch (e2) {
            if (e2.code !== 'ENOENT') throw e2;
          }
        } else {
          throw err;
        }
      }
    }
  }

  async _atomicWrite(filePath, data) {
    const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fsp.writeFile(tmp, data, 'utf8');
    try {
      await fsp.rename(tmp, filePath);
    } catch (err) {
      await this._safeUnlink(tmp);
      throw err;
    }
  }

  async _safeUnlink(p) {
    try {
      await fsp.unlink(p);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  async _readTask(filePath) {
    const raw = await fsp.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  }

  async _moveTask(id, fromState, toState, task) {
    const from = path.join(this.paths[fromState], `${id}.json`);
    const to = path.join(this.paths[toState], `${id}.json`);
    const payload = task ? JSON.stringify(task) : await fsp.readFile(from, 'utf8');
    await this._atomicWrite(to, payload);
    await this._safeUnlink(from);
  }

  async push(task) {
    if (task === undefined || task === null) {
      throw new TypeError('push: task is required');
    }
    const id = task.id && typeof task.id === 'string' && task.id.length > 0 ? task.id : newId();
    const record = {
      id,
      task,
      state: 'pending',
      attempts: 0,
      maxRetries: this.maxRetries,
      createdAt: now(),
      updatedAt: now(),
      lastError: null,
      nextRunAt: 0,
    };
    const target = path.join(this.paths.pending, `${id}.json`);
    await this._atomicWrite(target, JSON.stringify(record));
    this._kick();
    return id;
  }

  _kick() {
    if (this._running && !this._shuttingDown) {
      this._schedule(0);
    }
  }

  _schedule(ms) {
    if (this._loopTimer) return;
    this._loopTimer = setTimeout(() => {
      this._loopTimer = null;
      this._loop().catch(() => {});
    }, ms);
    if (this._loopTimer.unref) this._loopTimer.unref();
  }

  worker(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('worker: handler must be a function');
    }
    this._handler = fn;
    if (!this._running) {
      this._running = true;
      this._shuttingDown = false;
      this._schedule(0);
    }
    return this;
  }

  async _loop() {
    if (this._loopBusy) return;
    this._loopBusy = true;
    try {
      if (!this._handler || this._shuttingDown) return;
      while (!this._shuttingDown && this._active < this.concurrency) {
        const took = await this._tryAcquireOne();
        if (!took) break;
      }
    } finally {
      this._loopBusy = false;
    }
    if (!this._shuttingDown) {
      const hasCapacity = this._active < this.concurrency;
      this._schedule(hasCapacity ? this.pollInterval : 50);
    }
  }

  async _tryAcquireOne() {
    let names;
    try {
      names = await fsp.readdir(this.paths.pending);
    } catch (err) {
      if (err.code === 'ENOENT') return false;
      throw err;
    }
    const candidates = names.filter((n) => n.endsWith('.json'));
    const eligible = [];
    const deferred = [];
    for (const name of candidates) {
      const p = path.join(this.paths.pending, name);
      try {
        const rec = await this._readTask(p);
        if (rec && typeof rec.nextRunAt === 'number' && rec.nextRunAt > now()) {
          deferred.push(rec.nextRunAt - now());
        } else {
          eligible.push(name);
        }
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        try {
          const p2 = path.join(this.paths.failed, name);
          await this._atomicWrite(p2, JSON.stringify({
            id: name.replace(/\.json$/, ''),
            error: `unreadable task: ${err.message}`,
            state: 'failed',
            updatedAt: now(),
          }));
          await this._safeUnlink(p);
        } catch (_) {
          /* ignore */
        }
      }
    }
    if (eligible.length === 0) {
      if (deferred.length > 0) {
        deferred.sort((a, b) => a - b);
        this._schedule(Math.max(5, deferred[0]));
      }
      return false;
    }
    eligible.sort();
    for (const name of eligible) {
      const id = name.replace(/\.json$/, '');
      const src = path.join(this.paths.pending, name);
      const dst = path.join(this.paths.running, name);
      try {
        await fsp.rename(src, dst);
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        return false;
      }
      this._active += 1;
      const promise = this._runOne(dst, id).finally(() => {
        this._active -= 1;
        this._inflight.delete(promise);
        if (!this._shuttingDown) this._schedule(0);
      });
      this._inflight.add(promise);
      return true;
    }
    return false;
  }

  async _runOne(runningPath, id) {
    let record;
    try {
      record = await this._readTask(runningPath);
    } catch (err) {
      return;
    }
    if (!record || typeof record !== 'object') record = { id };
    record.id = record.id || id;
    record.state = 'running';
    record.updatedAt = now();
    record.attempts = Number.isInteger(record.attempts) ? record.attempts : 0;

    try {
      await this._atomicWrite(runningPath, JSON.stringify(record));
    } catch (_) {
      /* best effort */
    }

    let result;
    let error = null;
    try {
      result = await this._handler(record.task, {
        id: record.id,
        attempts: record.attempts,
        queue: this,
      });
    } catch (err) {
      error = err;
    }

    if (error === null) {
      const doneRecord = {
        ...record,
        state: 'done',
        updatedAt: now(),
        attempts: record.attempts + 1,
        result: result === undefined ? null : result,
        lastError: null,
      };
      try {
        await this._moveTask(id, 'running', 'done', doneRecord);
      } catch (err) {
        try {
          await this._safeUnlink(runningPath);
        } catch (_) { /* ignore */ }
      }
      return;
    }

    const attempts = record.attempts + 1;
    const maxRetries = Number.isInteger(record.maxRetries) ? record.maxRetries : this.maxRetries;
    const errMessage = error && error.message ? error.message : String(error);
    const errStack = error && error.stack ? error.stack : null;

    if (attempts <= maxRetries) {
      const delay = this.retryBaseDelay * Math.pow(2, attempts - 1);
      const backoff = {
        ...record,
        state: 'pending',
        attempts,
        updatedAt: now(),
        lastError: { message: errMessage, stack: errStack },
        nextRunAt: now() + delay,
      };
      try {
        await this._moveTask(id, 'running', 'pending', backoff);
      } catch (err) {
        try {
          await this._safeUnlink(runningPath);
        } catch (_) { /* ignore */ }
      }
      return;
    }

    const failedRecord = {
      ...record,
      state: 'failed',
      attempts,
      updatedAt: now(),
      lastError: { message: errMessage, stack: errStack },
    };
    try {
      await this._moveTask(id, 'running', 'failed', failedRecord);
    } catch (err) {
      try {
        await this._safeUnlink(runningPath);
      } catch (_) { /* ignore */ }
    }
  }

  async stats() {
    const out = {};
    for (const state of STATES) {
      try {
        const names = await fsp.readdir(this.paths[state]);
        out[state] = names.filter((n) => n.endsWith('.json')).length;
      } catch (err) {
        if (err.code === 'ENOENT') {
          out[state] = 0;
        } else {
          throw err;
        }
      }
    }
    return out;
  }

  async close({ timeout = 30000 } = {}) {
    this._shuttingDown = true;
    if (this._loopTimer) {
      clearTimeout(this._loopTimer);
      this._loopTimer = null;
    }
    const drained = Promise.allSettled(Array.from(this._inflight));
    let timer = null;
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(resolve, timeout);
      if (timer.unref) timer.unref();
    });
    await Promise.race([drained, timeoutPromise]);
    if (timer) clearTimeout(timer);
    this._running = false;
    return this;
  }

  async drain() {
    while (true) {
      const s = await this.stats();
      if (s.pending === 0 && s.running === 0 && this._inflight.size === 0) break;
      await sleep(this.pollInterval);
    }
  }
}

module.exports = { TaskQueue, newId, sleep, STATES };
