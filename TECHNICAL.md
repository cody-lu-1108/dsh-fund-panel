# dsh-fund-panel 技术报告

面向接手的人：只讲行为与口径，不贴源码。所有数字都对应 `index.js` / `client.js` 里的常量，改代码时请同步改这里。

## 1. 设计目标与边界

**目标**：在 DSH 会话里提供一块只读为主的基金看板——公开净值、按账本重算的持仓、当日盈亏、定投预估、可确证的警告，加一个不会污染用户会话的问答窗。

**边界（明确不做）**：

- 不下单、不读写支付宝；拿不到份额、成交确认、费用、渠道限额。
- 不做盘中估值。2026 年起实时估值已下架，一切数字以收盘后公布的净值为准。
- 不预测。没有目标价、没有命中率、没有「明日必涨」这类字段。
- 不做多用户与鉴权：路由是开放的，只在 `127.0.0.1` 有意义。

## 2. 架构

```
┌────────────────────────── DSH Host 进程 ──────────────────────────┐
│  index.js                                                        │
│   ├─ ensureData()      ~/.dsh-fund-panel/ 初始化（首次建空账本）    │
│   ├─ loadFunds()       读 holdings.json（或行 config.funds）       │
│   ├─ buildPayload()    并发抓 6 只 → 算份额/市值/盈亏 → 合并 purchases│
│   ├─ 缓存 5 分钟        ?refresh=1 绕过                             │
│   └─ 路由 /plugin/fund-panel/{data.json, ask}                      │
│         ▲                                    │                    │
│         │ fetch(JSON)                        │ POST {text,history} │
│         │                                    ▼                    │
│         │                             ctx.agents.create() 侧 agent │
│         │                             （独立会话，不写用户对话）     │
└─────────┼────────────────────────────────────────────────────────┘
          │
┌─────────┴──────────────── 浏览器（DSH Web UI）────────────────────┐
│  client.js  注册 conversation.view 标签「基金看板」                │
│   ├─ 总览 / 走势图 / 账本 / 下一笔买入 / 卡片墙 / 警告条            │
│   ├─ 日报·周报（读 payload.brief，可为 null）                       │
│   └─ 问答窗（localStorage 存历史，最多 80 条）                      │
└───────────────────────────────────────────────────────────────────┘
          │ 读写
          ▼
   ~/.dsh-fund-panel/holdings.json   （用户数据，不在包内）
   ~/.dsh-fund-panel/brief.json      （可选）
```

数据目录由 `DSH_FUND_PANEL_DIR` 覆盖，否则 `os.homedir()/.dsh-fund-panel`。包体只读，数据可写。

## 3. 数据模型

### holdings.json

| 字段 | 类型 | 语义 |
| --- | --- | --- |
| `version` | number | 每次原子写自增，仅供排查 |
| `baseDate` | string \| null | 用户填快照的日期，仅注释用 |
| `note` | string | 首次生成时的字段说明，可忽略 |
| `purchases` | array | 手动买入流水，见下 |
| `funds` | array | 跟踪的基金，一只一条 |

`funds[]`：

| 字段 | 语义 |
| --- | --- |
| `code` | 6 位代码，非法条目会被过滤掉 |
| `name` | 展示名；Host 若从接口取到 `fS_name` 会优先用接口名 |
| `short` | 图例简称，缺省空串 |
| `baseShares` / `baseCost` | 基准快照（份额 / 成本元），缺省 0 |
| `dailyBuy` | 每交易日定投额，0 表示不投 |
| `feeRate` | 申购费率，如 0.0015 |
| `confirmDays` | 确认天数，境内 1、QDII 2，仅用于展示与起息日推算 |
| `startDate` | 定投起投日 `YYYY-MM-DD`，`null` 表示不折算定投 |
| `since` | 持仓起始日，用于限定回撤窗口，可空 |
| `role` | 自由标签，如「定投」「候选」 |

`purchases[]`：`{ id, date, code, amount, shares?, nav?, note }`。
校验规则：`code` 必须 6 位、`amount` 必须 > 0，否则整条忽略（不会拖垮账本）。

### brief.json（可选）

`{ daily?, weekly?, forecast?, alert? }`，由外部 agent 生成。面板只读：`daily.title/today/week/stats`、`weekly.sections/decision/stats`、`forecast.body/scenarios`、`alert.level/title/body/action`。文件不存在时 `brief === null`，对应区块整块不渲染。

## 4. 外部数据源与缓存

| 用途 | 接口 | 关键字段 |
| --- | --- | --- |
| 名称 + 完整净值序列 | `fund.eastmoney.com/pingzhongdata/<code>.js` | `fS_name`、`Data_netWorthTrend` |
| 最新净值 + 申购状态 | `api.fund.eastmoney.com/f10/lsjz?fundCode=<code>&pageIndex=1&pageSize=2` | `FSRQ`、`DWJZ`、`JZZZL`、`SGZT`、`SHZT` |

- 请求带浏览器 UA，`AbortController` 超时 **15 秒**，失败重试 **1 次**，间隔 **500 ms**。
- 面板图表序列截取最近 **4000** 个净值点（`CHART_POINTS`，覆盖最长 15 年的基金）；份额折算始终用完整序列。
- 时间戳是北京时间零点，一律按 `Asia/Shanghai` 格式化，避免整体错一天。
- 成功结果缓存 **5 分钟**（`CACHE_TTL_MS`）。`?refresh=1` 强制绕过——这是 20:00 / 24:00 发布窗口的轮询路径，否则 19:58 的缓存会挡住新净值。
- 全部基金都抓失败时，**保留上一次成功的 payload** 并打 `stale: true`，不把错误页覆盖上去。
- 并发请求做单飞（`inflight`）：同一时刻只有一个构建在跑。

## 5. 计算口径

设某只基金：`baseShares`、`baseCost`、`dailyBuy`、`feeRate`、`startDate`、`nav`、`prevNav`、`navDate`、`today`。

**定投折算**（逐条净值记录，满足 `startDate ≤ day ≤ min(navDate, today)` 且 `nav > 0`）：

```
accrual.shares += dailyBuy × (1 − feeRate) / nav
accrual.cost   += dailyBuy
accrual.days   += 1
```

没有净值的日子（周末、节假日）自然不买——这正是「每个交易日定额」的行为。

**手动买入**：有 `shares` 就用它；否则 `amount × (1 − feeRate) / (purchase.nav ?? 最新 nav)`。

**持仓**：

```
shares = baseShares + accrual.shares + manualShares        （4 位小数）
cost   = baseCost   + accrual.cost   + manualCost          （2 位）
value  = nav × shares                                      （2 位）
pnl    = value − cost                                      （2 位）
pnlPct = pnl / cost × 100                                  （2 位，cost ≤ 0 时为 null）
```

**当日盈亏**（只用「最近两个已公布净值日」，QDII 因此天然晚一天）：

```
dayPnl = shares × (nav − prevNav)                          （2 位；shares = 0 时为 null）
```

**组合汇总**：

```
totalValue = Σ value
totalCost  = Σ cost（仅 shares > 0）
totalPnl   = totalValue − totalCost（totalCost ≤ 0 时为 null）
dailyBudget = Σ dailyBuy
```

**总收益一致性**：面板下图「总收益」取单只 `pnl`，全部持有基金相加恒等于 `totalPnl`（同一公式、同一批 nav；空仓基金为 null，不计入）。

**最大回撤**：在有 `since` 时截取 `since` 之后的净值序列，否则用完整图表序列，取峰谷跌幅（≤ 0）。

**红色告警**：任一 `ok && shares > 0` 的基金满足 `pnlPct ≤ −15` 或 `maxDd ≤ −15`，整个面板切红主题。阈值常量 `RED_ALERT_PCT = −15`。

**下一笔买入预估**：

```
net        = dailyBuy × (1 − feeRate)
added      = net / nav
sharesNext = shares + added
情景值     = sharesNext × nav × (1 ± 1%)     （三档：−1% / 0 / +1%）
```

情景只是展示，不是预测。

## 6. 面板问答桥

- `POST /plugin/fund-panel/ask`，body `{ text, sessionId?, history? }`，返回 `{ ok, reply, ledger, elapsedMs }`。
- **不写用户会话**：宿主用 `ctx.agents.create({ agentOptions: { provider, model } })` 建一个独立 agent，模型路由取自 `agentFor(sessionId).model.current()`；取不到就交给部署默认选择。
- 首条消息带前言（`SIDE_PREFACE`）：说明它是看板助手、没有文件读写工具、记账要用 `/buy`、改界面要先确认、回答 5 句以内。
- **历史回放**：只有当侧 agent 是新建的，才把客户端传来的最近 10 条压成 1600 字以内的「此前的面板对话」塞进首条消息；热 agent 本来就有上下文，不重复喂。
- 单飞 + 超时：同时只回答一个；`whenIdle()` 等 **120 秒**，超时 `cancel` 并返回「回答超时」。
- 复用与回收：闲置 **10 分钟**自动 `dispose`，插件卸载时也会 dispose。
- 读取回答：取等待期间新增的事件里最后一条 `assistant/message` 的文本（兼容 `content` 为字符串或 block 数组两种形状）。
- **已确认的事实**：这样创建出来的 agent 只有对话能力，没有文件工具——它读不到也改不了 `holdings.json`，所以记账必须由 Host 做。

## 7. 记账命令与原子写

`/ask` 在处理模型之前先尝试 `runLedgerCommand(text)`，命中就完全不走模型（算术不能靠猜）：

| 输入 | 行为 |
| --- | --- |
| `/buy <code> <amount> [shares] [nav]` | 追加一条 purchases，id 形如 `p-20261205-1` |
| `/list` | 列出全部流水 |
| `/del <id>`（也接受 `/delete` `/undo`） | 删除该条 |
| 自然语言：含 6 位代码 + 「买了/买入/申购/加仓/补了/手动买」+「N 元」 | 同 `/buy`，只记金额 |

写入流程：读文件 → 在内存里改 → 写 `holdings.json.tmp` → `rename` 原子替换 → 清空 payload 缓存。失败时原文件不动。

## 8. 路由清单

| 路由 | 方法 | 说明 |
| --- | --- | --- |
| `/plugin/fund-panel/data.json` | GET | 面板全部数据；`?refresh=1` 绕过缓存。`access-control-allow-origin: *` |
| `/plugin/fund-panel/ask` | POST / OPTIONS | 问答与记账；CORS 同上 |

两者都注册在 `ctx.webServer` 上，随插件卸载一起注销。**没有鉴权**。

## 9. 客户端行为

- **时间口径**：按 `Asia/Shanghai` 取小时，`≥ 20` 判为「今日」，否则「昨日」；标签里的日期是**记账日**（今日 = 今天，昨日 = 昨天），不是各只基金各自的净值日。每张卡片和账本行仍标自己的净值日。
- **刷新节拍**：每 60 秒比较一次「日期|day/evening」键，跨 20:00 / 24:00 时自动强刷；手动 REFRESH 也会强刷。
- **区间**：`1M / 3M / 1Y / 全部` 对应 21 / 63 / 252 / 全部历史交易日，默认 1Y。窗口一变，区间涨跌、净值日数、最高最低同步重算。\n- **长序列渲染**：超过 900 个点时按步长抽稀后画折线（末点必留），避免 10 年序列产生几十万字符的 path。\n- **横轴刻度**：窗口跨度 > 730 天时显示年份（2016 / 2019 …），否则显示 MM-DD；重复年份会去重。
- **成本虚线**：`cost / shares`，颜色 `#ff2fb3`，虚线 7/6，只有线、没有文字标注；没份额的基金不画。
- **纵轴小数自适应**：`decimals = clamp(0, 4, ceil(-log10((hi − lo) / 4)) + 1)`，区间宽就 2 位、窄就 4 位。右轴是相对区间起点的涨跌幅，固定 1 位。
- **警告条**（总资产下方，琥珀色一行）：① 持有基金的 `navAt` 距记账日 ≥ 2 天；② `subscribe` 含「暂停」；③ 某只 `ok === false`。三条都不命中就不渲染。
- **首屏引导**：`funds.length === 0` 时显示账本路径 + 一段示例 JSON，而不是画空图。
- **问答窗**：Enter 发送、Shift+Enter 换行（输入法组合中不触发）；消息存 `localStorage` 键 `qfp-chat:<sessionId>`，最多 80 条；每次请求带最近 10 条历史。清空（CLEAR）会连存储一起删。
- **崩溃兜底**：`PanelBoundary` 捕获渲染异常并显示错误信息，不让整块视图变成黑屏。

## 10. 已知限制与后续

限制：

1. 份额是推算值，非支付宝确认值；`baseShares/baseCost` 只能靠用户自己校准。
2. 净值滞后（QDII 更明显），面板不做跨基金同日对齐，逐只标日期。
3. 定投扣款失败**无法自动检测**——渠道侧没有回执；只能靠用户报或看支付宝。
4. 路由无鉴权，仅限本机。
5. 缓存 5 分钟；20:00 刚过的一小段时间可能仍是 T−1 的数，靠 REFRESH 或下一个节拍纠正。

可做项：

- 账本行内编辑（现在只能改 JSON 或敲命令）。
- 净值日期晚于记账日时的「未更新」逐只提示（当前只在 ≥ 2 天时提示）。
- 把 `brief.json` 的生成搬进插件内置定时任务。
- 可选的简单 token 鉴权，方便局域网只读查看。
