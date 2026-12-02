# logq

> 零依赖日志查询器。一行命令查日志，不用装 ELK。

```bash
logq app.log --level ERROR --stats
```

## 为什么用它

| | logq | grep | ELK |
|---|---|---|---|
| 依赖 | **0** | 系统自带 | 要跑 JVM + ES |
| 懂日志结构 | ✅ 识别时间戳/级别 | ❌ 纯文本 | ✅ |
| 按时间过滤 | ✅ | ❌ | ✅ |
| 聚合统计 | ✅ | 要 awk | ✅ |
| 启动 | 50ms | 0 | 30s+ |

**定位：单机、临时排查、CI 日志分析。** 要长期存储和检索用 ELK，要临时看日志用 logq。

## 安装

```bash
node bin/logq app.log --stats
# 或全局
npm link && logq app.log --stats
```

## 用法

```bash
# 1. 看错误统计
logq app.log --level ERROR --stats

# 2. 按时间窗口查
logq app.log --since "2026-12-02 09:00:00" --until "2026-12-02 10:00:00"

# 3. 搜关键词
logq app.log --contains timeout -n 20

# 4. 正则
logq app.log --regex "timeout \d+ms"

# 5. 管道
cat app.log | logq - --level ERROR,WARN --json | jq '.[].msg'

# 6. 多级别
logq app.log --level ERROR,WARN,FATAL
```

## 支持的时间戳格式

自动识别，无需配置：

| 格式 | 示例 |
|---|---|
| ISO8601 | `2026-12-02T09:30:00Z` |
| ISO8601 + 时区 | `2026-12-02T09:30:00.123+08:00` |
| 空格分隔 | `2026-12-02 09:30:00` |
| Apache/Nginx | `[02/Dec/2026:09:30:00 +0800]` |
| epoch 秒 | `1796174400` |
| epoch 毫秒 | `1796174400000` |

## 支持的级别

`ERROR` `WARN`（含 `WARNING`）`INFO` `DEBUG` `TRACE` `FATAL`

大小写不敏感。识别不到的行级别为 `null`，仍可被 `--contains` / `--regex` 匹配。

## 输出示例

```bash
$ logq sample.log --stats
总行数: 6
时间范围: 2026-12-02T01:32:00.000Z ~ 2026-12-02T10:01:00.000Z

按级别:
  ERROR    2
  INFO     2
  DEBUG    1
  WARN     1

按小时 (Top 10):
  2026-12-02T09  4
  2026-12-02T01  1
  2026-12-02T10  1
```

## API（作为模块用）

```js
const { parseLine, filterLines, aggregate, topN } = require('./src/logq.js')

const parsed = parseLine('2026-12-02 09:30:00 ERROR db down')
// { ts: 1796203800000, level: 'ERROR', msg: 'db down', raw: '...' }

const errors = filterLines(lines, { level: ['ERROR'], since: Date.now() - 3600_000 })
const stats = aggregate(lines)
// { total, byLevel, byHour, firstTs, lastTs }
```

## 已知限制

- 不解析多行日志（Java 堆栈会拆成多行）
- `byHour` 用**本地时区**分桶
- 超大文件一次性读入内存（>1GB 建议先 split）

## License

MIT
