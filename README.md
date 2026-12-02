# devkit

> 零依赖 DevOps 工具箱。6 个命令，一个入口，不装任何 npm 包。

```bash
devkit csv data.csv "SELECT name WHERE age > 30"
devkit log app.log --level ERROR --stats
devkit port 127.0.0.1 1-1000
devkit diff diff a.txt b.txt
devkit serve --port 3000
```

## 为什么是零依赖

| | devkit | 常规方案 |
|---|---|---|
| 安装 | `git clone` 即可 | `npm i` 拉几百个包 |
| 依赖树 | **0** | csv-parse + winston + node-ip + diff + express + bull… |
| 启动 | ~50ms | 500ms+ |
| 离线 | ✅ 完全离线可用 | 需联网装包 |
| 供应链风险 | **0** | 每个包都是攻击面 |

所有代码只用 Node 内置模块（`fs` `path` `http` `net` `crypto` `readline`）。

## 安装

```bash
git clone <repo> && cd devkit
node bin/devkit list        # 直接跑

# 或全局
npm link
devkit list
```

## 6 个命令

### `devkit csv` — CSV 查询

用 SQL 语法查 CSV，不用写代码。

```bash
devkit csv users.csv "SELECT name,age WHERE age > 30 ORDER BY age DESC LIMIT 10"
devkit csv users.csv "SELECT * WHERE city contains 北京" --json
cat data.csv | devkit csv - "SELECT COUNT(*)"
```

支持：`SELECT` / `WHERE`（`> < = != >= <= contains`）/ `ORDER BY` / `LIMIT`
正确处理：引号内逗号、引号内换行、`""` 转义、UTF-8 BOM、CRLF

### `devkit log` — 日志分析

```bash
devkit log app.log --level ERROR --stats
devkit log app.log --since "2026-12-02 09:00:00" --until "2026-12-02 10:00:00"
devkit log app.log --regex "timeout \d+ms" -n 20
```

自动识别 6 种时间戳：ISO8601 / 空格分隔 / Apache / epoch 秒 / epoch 毫秒
自动识别级别：ERROR WARN INFO DEBUG TRACE FATAL

### `devkit port` — 端口探测

```bash
devkit port 127.0.0.1 1-1000
devkit port example.com 80,443,8080 --json
devkit port 192.168.1.1 1-65535 --concurrency 500 --timeout 300
```

实测：**200 个端口 16ms**（并发 100）。20 个常见端口服务名映射。

### `devkit diff` — 文本差分

```bash
devkit diff diff old.txt new.txt
devkit diff patch file.txt changes.diff
```

真正的 **Myers 差分算法**（O(ND)），输出标准 unified diff（`--- +++ @@`），支持应用补丁。

### `devkit serve` — 短链服务

```bash
devkit serve --port 3000
curl -X POST localhost:3000/api/shorten -d '{"url":"https://example.com"}'
# → {"code":"abc1234","shortUrl":"http://localhost:3000/abc1234"}
```

SQLite-free 文件存储，限流、统计、优雅关闭。

### `devkit queue` — 任务队列

```bash
devkit queue
```

文件持久化队列，崩溃自动恢复（running → pending），失败重试指数退避。

## 组合用法

```bash
# 日志里找出错最多的接口
devkit log app.log --level ERROR | grep -oP '/api/\w+' | sort | uniq -c | sort -rn | head

# CSV 转 JSON 后给 jq
devkit csv data.csv "SELECT * WHERE status = active" --json | jq '.[].email'

# 扫描内网后统计开放端口
devkit port 192.168.1.1 1-10000 --json | jq '[.ports[] | select(.open)] | length'
```

## 目录结构

```
devkit/
├── bin/devkit              # 统一入口（命令分发）
├── tools/
│   ├── csvq/               # CSV 查询
│   ├── logq/               # 日志分析
│   ├── portscan-lite/      # 端口探测
│   ├── burn-project/repo/  # tdiff + taskq + microx
│   └── shortlink-v2/repo/  # 短链服务
└── package.json
```

每个工具都可以独立使用：`node tools/csvq/bin/csvq data.csv "SELECT *"`

## 已知限制

- `csv` 的 `WHERE` 只支持单条件（无 AND/OR）
- `log` 不解析多行堆栈
- `serve` 用文件存储，不适合高并发
- `queue` 单机文件锁，不支持多机

这些是**故意的取舍**：保持零依赖、单文件、可读。

## License

MIT
