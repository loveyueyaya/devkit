# csvq

> 零依赖 CSV 查询器。用 SQL 语法查 CSV，不需要装任何东西。

```bash
node bin/csvq data.csv "SELECT name,age WHERE age > 30 ORDER BY age DESC LIMIT 5"
```

## 为什么用它

| | csvq | 传统做法 |
|---|---|---|
| 依赖 | **0**（纯 Node 内置模块） | 要装 pandas / csvkit / jq |
| 启动 | ~50ms | pandas 冷启动 1-2s |
| 语法 | SQL 子集 | 各工具不同 |
| 中文 | 原生支持 | 常需指定编码 |

## 安装

```bash
# 方式一：直接跑
node bin/csvq data.csv "SELECT *"

# 方式二：全局链接（之后可直接 csvq）
npm link
csvq data.csv "SELECT *"
```

## 用法

```bash
# 1. 基础查询
csvq users.csv "SELECT name,age"

# 2. 条件过滤
csvq users.csv "SELECT * WHERE age > 30"

# 3. 排序 + 限制
csvq users.csv "SELECT name WHERE city = 北京 ORDER BY age DESC LIMIT 10"

# 4. 模糊匹配
csvq logs.csv "SELECT * WHERE message contains error"

# 5. JSON 输出（接管道）
csvq data.csv "SELECT name,age WHERE age > 25" --json | jq '.[].name'

# 6. 从 stdin 读
cat data.csv | csvq - "SELECT COUNT(*)"
```

## 查询语法

```
SELECT col1,col2 | SELECT *
WHERE col op value      op ∈ { > < = != >= <= contains }
ORDER BY col [DESC]
LIMIT n
```

子句顺序必须是 `SELECT → WHERE → ORDER BY → LIMIT`，与 SQL 一致。

## 输出格式

| 参数 | 输出 |
|---|---|
| （默认） | 对齐表格 + 行数统计 |
| `--json` | JSON 对象数组 |
| `--csv` | 标准 CSV（可再次导入） |

## CSV 解析能力

正确处理以下边界情况（均有测试覆盖）：

- ✅ 双引号包裹的字段
- ✅ 字段内含逗号：`"hello, world"`
- ✅ 字段内含换行：`"line1\nline2"`
- ✅ 双引号转义：`"say ""hi"""`
- ✅ UTF-8 BOM
- ✅ CRLF / LF / CR 三种换行

## 性能

纯流式字符串扫描，无正则回溯。10 万行 CSV（约 5MB）解析 + 查询在普通笔记本上约 200-400ms。

## 已知限制

- `WHERE` 只支持单条件（不支持 `AND` / `OR`）
- 不支持 `JOIN`、`GROUP BY`
- 数字比较会自动转数字，但输出仍为字符串

需要更复杂的查询，建议用 `duckdb` 或 `sqlite3`。csvq 的定位是**快速、零依赖、够用**。

## License

MIT
