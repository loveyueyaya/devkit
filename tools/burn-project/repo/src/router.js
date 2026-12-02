'use strict';

function parsePattern(pattern) {
  if (typeof pattern !== 'string') {
    throw new TypeError('path pattern must be a string');
  }
  const segments = pattern.split('/').filter((s, i) => s !== '' || i === 0);
  // 重新构建确保以 / 开头
  const norm = pattern.startsWith('/') ? pattern : '/' + pattern;
  const parts = norm.split('/').filter((s, idx) => idx === 0 ? true : s !== '');
  // parts[0] === ''
  const keys = [];
  const regexParts = [];
  for (let i = 1; i < parts.length; i++) {
    const seg = parts[i];
    if (seg === '*') {
      keys.push({ name: '*', wildcard: true });
      regexParts.push('(.*)');
    } else if (seg.startsWith(':')) {
      const name = seg.slice(1);
      keys.push({ name, wildcard: false });
      regexParts.push('([^/]+)');
    } else if (seg.includes(':')) {
      // 支持 /user/:id.json 这类内嵌参数
      let name = null;
      const inner = seg.replace(/:([A-Za-z0-9_]+)/g, (m, n) => {
        name = n;
        return '([^/]+?)';
      });
      if (name) {
        keys.push({ name, wildcard: false });
        regexParts.push(escapeRegex(inner).replace(/\\\(\\\[\^\\\/\\\]\\\+\\\?\\\)/, '([^/]+?)'));
      } else {
        regexParts.push(escapeRegex(seg));
      }
    } else {
      regexParts.push(escapeRegex(seg));
    }
  }
  const regexStr = '^/' + regexParts.join('/') + '/?$';
  let regex;
  try {
    regex = new RegExp(regexStr);
  } catch (e) {
    regex = new RegExp('^' + escapeRegex(norm) + '/?$');
  }
  return { regex, keys };
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function match(method) {
  return (pattern) => {
    const { regex, keys } = parsePattern(pattern);
    return (path) => {
      const m = regex.exec(path);
      if (!m) return null;
      const params = Object.create(null);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const val = m[i + 1];
        if (val === undefined) continue;
        if (key.wildcard) {
          params['*'] = val;
        } else {
          try {
            params[key.name] = decodeURIComponent(val);
          } catch (e) {
            params[key.name] = val;
          }
        }
      }
      return params;
    };
  };
}

function compileHandler(handler) {
  if (typeof handler !== 'function') {
    throw new TypeError('handler must be a function');
  }
  return handler;
}

class Router {
  constructor() {
    this.stack = [];
    this.methods = ['get', 'post', 'put', 'delete', 'patch', 'head', 'options'];
    for (const m of this.methods) {
      if (m === 'delete') {
        this['delete'] = this._registerMethod('DELETE');
      } else {
        this[m] = this._registerMethod(m.toUpperCase());
      }
    }
  }

  _registerMethod(method) {
    return (path, ...handlers) => {
      if (typeof path === 'function') {
        handlers.unshift(path);
        path = '/';
      }
      if (handlers.length === 0) {
        throw new TypeError('at least one handler required');
      }
      this.stack.push({
        type: 'route',
        method,
        path,
        matcher: match(method)(path),
        handlers: handlers.map(compileHandler)
      });
      return this;
    };
  }

  use(...args) {
    let path = '/';
    let handlers;
    if (typeof args[0] === 'string') {
      path = args[0];
      handlers = args.slice(1);
    } else {
      handlers = args;
    }
    if (handlers.length === 0) {
      throw new TypeError('at least one handler required');
    }
    this.stack.push({
      type: 'middleware',
      path,
      matcher: path === '/' ? () => Object.create(null) : match('*')(path),
      handlers: handlers.map(compileHandler)
    });
    return this;
  }

  /**
   * 返回 [{ fn, isError }] 匹配的链
   */
  resolve(method, path) {
    const chain = [];
    for (const layer of this.stack) {
      if (layer.type === 'middleware') {
        const params = layer.matcher(path);
        if (params) {
          for (const h of layer.handlers) {
            chain.push({ fn: h, isError: h.length >= 4, params });
          }
        }
      } else if (layer.type === 'route') {
        if (layer.method !== method && !(layer.method === 'GET' && method === 'HEAD')) {
          continue;
        }
        const params = layer.matcher(path);
        if (params) {
          for (const h of layer.handlers) {
            chain.push({ fn: h, isError: h.length >= 4, params });
          }
        }
      }
    }
    return chain;
  }
}

/**
 * 执行中间件链。
 * 支持 next() / next(err)。
 */
function runChain(chain, ctx) {
  let idx = -1;

  function dispatch(i, err) {
    if (i <= idx) {
      return Promise.reject(new Error('next() called multiple times'));
    }
    idx = i;
    if (i >= chain.length) {
      if (err) throw err;
      return Promise.resolve();
    }
    const item = chain[i];
    ctx.params = item.params || Object.create(null);

    return new Promise((resolve, reject) => {
      let called = false;
      const next = (e) => {
        if (called) {
          return reject(new Error('next() called multiple times'));
        }
        called = true;
        let p;
        try {
          p = dispatch(i + 1, e);
        } catch (ex) {
          return reject(ex);
        }
        p.then(resolve, reject);
      };

      let ret;
      try {
        if (err) {
          if (!item.isError) {
            return next(err);
          }
          ret = item.fn(err, ctx.req, ctx.res, next);
        } else {
          if (item.isError) {
            return next();
          }
          ret = item.fn(ctx.req, ctx.res, next);
        }
      } catch (ex) {
        return reject(ex);
      }

      if (ret && typeof ret.then === 'function') {
        ret.then(() => {
          if (!called && ctx.res.writableEnded) {
            called = true;
            resolve();
          }
        }, (e) => {
          if (called) return;
          called = true;
          // 将异常交给错误中间件
          let p;
          try {
            p = dispatch(i + 1, e || new Error('middleware rejected'));
          } catch (ex) {
            return reject(ex);
          }
          p.then(resolve, reject);
        });
      }
    });
  }

  return dispatch(0);
}

module.exports = { Router, runChain, parsePattern };
