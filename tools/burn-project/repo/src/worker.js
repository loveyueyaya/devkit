'use strict';

const path = require('node:path');
const { TaskQueue } = require('./queue');

function log(...args) {
  process.stdout.write(`[worker ${process.pid}] ${args.join(' ')}\n`);
}

function logErr(...args) {
  process.stderr.write(`[worker ${process.pid}] ${args.join(' ')}\n`);
}

async function main() {
  const dir = process.env.TASKQ_DIR
    ? path.resolve(process.env.TASKQ_DIR)
    : path.resolve(process.cwd(), '.taskq');

  const concurrency = positiveInt(process.env.TASKQ_CONCURRENCY, 4);
  const maxRetries = nonNegativeInt(process.env.TASKQ_MAX_RETRIES, 3);
  const pollInterval = positiveInt(process.env.TASKQ_POLL_INTERVAL, 200);
  const retryBaseDelay = positiveInt(process.env.TASKQ_RETRY_BASE_DELAY, 100);

  const queue = new TaskQueue({
    dir,
    concurrency,
    maxRetries,
    pollInterval,
    retryBaseDelay,
  });

  await queue.init();
  const initial = await queue.stats();
  log('started', `dir=${dir}`, `concurrency=${concurrency}`, `stats=${JSON.stringify(initial)}`);

  queue.worker(async (task, ctx) => {
    log('begin', `id=${ctx.id}`, `attempt=${ctx.attempts + 1}`, `task=${safeJson(task)}`);
    const result = await handleTask(task, ctx);
    log('end', `id=${ctx.id}`);
    return result;
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) {
      logErr(`received ${signal} again, forcing exit`);
      process.exit(130);
      return;
    }
    shuttingDown = true;
    log(`received ${signal}, draining in-flight tasks...`);
    try {
      await queue.close({ timeout: 60000 });
      const final = await queue.stats();
      log('shutdown complete', `stats=${JSON.stringify(final)}`);
      process.exit(0);
    } catch (err) {
      logErr('shutdown error:', err && err.stack ? err.stack : String(err));
      process.exit(1);
    }
  };

  process.on('SIGINT', () => { shutdown('SIGINT').catch(() => process.exit(1)); });
  process.on('SIGTERM', () => { shutdown('SIGTERM').catch(() => process.exit(1)); });
  process.on('uncaughtException', (err) => {
    logErr('uncaughtException:', err && err.stack ? err.stack : String(err));
  });
  process.on('unhandledRejection', (reason) => {
    logErr('unhandledRejection:', reason && reason.stack ? reason.stack : String(reason));
  });
}

// 默认处理器：演示用的任务处理逻辑。
// 支持任务形如 { type: 'sleep', ms: 50 }，其他任务直接返回 { echo: task }。
async function handleTask(task, ctx) {
  if (task && task.type === 'sleep') {
    const ms = Number(task.ms) > 0 ? Number(task.ms) : 10;
    await new Promise((r) => setTimeout(r, ms));
    return { slept: ms };
  }
  if (task && task.type === 'fail') {
    throw new Error(task.message || 'task requested failure');
  }
  return { echo: task, attempt: ctx.attempts + 1 };
}

function safeJson(v) {
  try {
    return JSON.stringify(v);
  } catch (_) {
    return String(v);
  }
}

function positiveInt(v, def) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : def;
}

function nonNegativeInt(v, def) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : def;
}

if (require.main === module) {
  main().catch((err) => {
    logErr('fatal:', err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
}

module.exports = { main, handleTask };
