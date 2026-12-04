/**
 * Host half of the fund dashboard.
 *
 * Fetches public fund data from Eastmoney in Node (no browser CORS), caches it
 * for a few minutes, and serves one read-only JSON route that the Client panel
 * polls. Nothing here touches a brokerage or an Alipay session: the numbers are
 * public NAV, publication state, and a position value recomputed from the
 * ledger the user keeps in their own data directory.
 *
 * User data lives OUTSIDE the package (default `~/.dsh-fund-panel`, override
 * with `DSH_FUND_PANEL_DIR` or the row config), so the package can be installed
 * read-only from npm while the ledger stays writable.
 */

import { mkdir, readFile, writeFile as writeFileAsync, rename } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Read-only route the Client panel fetches. */
const ROUTE_PATH = '/plugin/fund-panel/data.json'

/** Panel chat endpoint; the Client posts one question and gets the answer back. */
const ASK_PATH = '/plugin/fund-panel/ask'

/** Page turns the whole HUD red at or below this loss / drawdown, in percent. */
const RED_ALERT_PCT = -15

/** Bumped whenever the payload shape changes, so a stale Host build is obvious. */
const PAYLOAD_VERSION = 3

/** How long a fetched payload stays fresh before the next request refetches it. */
const CACHE_TTL_MS = 5 * 60 * 1000

/** Per-request network timeout. */
const REQUEST_TIMEOUT_MS = 15000

/** How many NAV points the panel chart receives (full history for old funds). */
const CHART_POINTS = 4000

/** Browser-like UA; Eastmoney answers plain clients too but this avoids bot shaping. */
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/** Where the user's ledger and brief live. Never inside the package. */
let DATA_DIR =
  typeof process.env.DSH_FUND_PANEL_DIR === 'string' && process.env.DSH_FUND_PANEL_DIR.trim() !== ''
    ? process.env.DSH_FUND_PANEL_DIR.trim()
    : join(homedir(), '.dsh-fund-panel')

/** Editable position ledger. Created on first run; the user owns this file. */
let HOLDINGS_PATH = join(DATA_DIR, 'holdings.json')

/** Nightly / weekly brief written by an agent; optional. */
let BRIEF_PATH = join(DATA_DIR, 'brief.json')

/** Empty ledger written on first run. Funds are added by the user. */
const EMPTY_LEDGER = {
  version: 1,
  baseDate: null,
  note:
    '每只基金一条：code 6 位代码、baseShares/baseCost 为基准快照、dailyBuy 为每个交易日的定投金额、' +
    'feeRate 申购费率、confirmDays 确认天数（QDII 一般是 2）。purchases 是手动买入流水，由面板记账命令追加。',
  purchases: [],
  funds: [],
}

/**
 * Read a text file the user may have saved with an editor on Windows, which
 * likes to prepend a UTF-8 BOM. JSON.parse rejects it, so strip it first.
 * @param path the file path.
 * @returns the text without a leading BOM.
 */
async function readText(path) {
  return (await readFile(path, 'utf8')).replace(/^\uFEFF/, '')
}

/**
 * Read one optional JSON file.
 * @param path the file path.
 * @returns the parsed value, or null.
 */
async function readJson(path) {
  try {
    return JSON.parse(await readText(path))
  } catch {
    return null
  }
}

/** One-time data-directory bootstrap; resolves once the ledger file exists. */
let dataReady = null

/**
 * Create the data directory and a starter ledger on first run.
 * @returns a promise that settles when the directory is usable.
 */
async function ensureData() {
  if (dataReady === null) {
    dataReady = (async () => {
      await mkdir(DATA_DIR, { recursive: true })
      try {
        await readFile(HOLDINGS_PATH, 'utf8')
      } catch {
        await writeFileAsync(HOLDINGS_PATH, `${JSON.stringify(EMPTY_LEDGER, null, 2)}\n`, 'utf8')
      }
    })().catch(error => {
      dataReady = null
      throw error
    })
  }
  return await dataReady
}

/**
 * Deepest peak-to-trough drawdown of a NAV path, in percent.
 * @param values NAV values in date order.
 * @returns the drawdown (≤ 0), or null.
 */
function maxDrawdown(values) {
  if (!Array.isArray(values) || values.length < 2) return null
  let peak = -Infinity
  let worst = 0
  for (const value of values) {
    if (value > peak) peak = value
    const dd = (value / peak - 1) * 100
    if (dd < worst) worst = dd
  }
  return Number(worst.toFixed(2))
}

/**
 * GET one URL as text with an abort timeout and one retry.
 * @param url absolute URL.
 * @param headers extra request headers.
 * @returns the response body.
 */
async function getText(url, headers = {}) {
  let lastError = null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    try {
      const response = await fetch(url, {
        headers: { 'user-agent': USER_AGENT, ...headers },
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.text()
    } catch (error) {
      lastError = error
      if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 500))
    } finally {
      clearTimeout(timer)
    }
  }
  throw lastError instanceof Error ? lastError : new Error('request failed')
}

/** Trading-day label for a NAV timestamp. Eastmoney stamps midnight Beijing time. */
const DAY_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/**
 * Format a NAV timestamp as its Beijing-time calendar day.
 * @param timestamp epoch milliseconds.
 * @returns `YYYY-MM-DD`.
 */
function dayOf(timestamp) {
  return DAY_FORMAT.format(new Date(timestamp))
}

/**
 * Read one `var name = "..."` string out of the fund JS bundle.
 * @param source the JS text.
 * @param name the variable name.
 * @returns the decoded string, or ''.
 */
function readString(source, name) {
  const match = new RegExp(`var\\s+${name}\\s*=\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(source)
  if (match === null) return ''
  try {
    return JSON.parse(match[1])
  } catch {
    return ''
  }
}

/**
 * Read the `Data_netWorthTrend` JSON array out of the fund JS bundle.
 * @param source the JS text.
 * @returns the parsed array, or [].
 */
function readNavTrend(source) {
  const marker = 'Data_netWorthTrend'
  const at = source.indexOf(marker)
  if (at < 0) return []
  const start = source.indexOf('[', at)
  if (start < 0) return []
  const end = source.indexOf('];', start)
  if (end < 0) return []
  try {
    const parsed = JSON.parse(source.slice(start, end + 1))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/**
 * Fetch one fund: name, NAV series and the latest published NAV.
 * @param code six-digit fund code.
 * @returns a partial fund record.
 */
async function fetchFundJs(code) {
  const text = await getText(`https://fund.eastmoney.com/pingzhongdata/${code}.js`)
  const trend = readNavTrend(text)
  const series = trend
    .filter(point => typeof point?.y === 'number' && typeof point?.x === 'number')
    .map(point => [point.x, point.y])
    .slice(-CHART_POINTS)
  const latest = series[series.length - 1]
  const previous = series[series.length - 2]
  return {
    name: readString(text, 'fS_name') || code,
    series,
    fullSeries: trend
      .filter(point => typeof point?.y === 'number' && typeof point?.x === 'number')
      .map(point => [point.x, point.y]),
    nav: latest ? latest[1] : null,
    navAt: latest ? dayOf(latest[0]) : null,
    prevNav: previous ? previous[1] : null,
    prevNavAt: previous ? dayOf(previous[0]) : null,
    fetchedFromJs: true,
  }
}

/**
 * Fetch the latest published row, which carries the purchase/redemption state.
 * @param code six-digit fund code.
 * @returns publication state fields, or {}.
 */
async function fetchFundStatus(code) {
  const text = await getText(
    `https://api.fund.eastmoney.com/f10/lsjz?fundCode=${code}&pageIndex=1&pageSize=2`,
    { referer: 'https://fundf10.eastmoney.com/' },
  )
  const payload = JSON.parse(text)
  const row = payload?.Data?.LSJZList?.[0]
  if (!row) return {}
  return {
    date: row.FSRQ ?? null,
    nav: row.DWJZ === undefined ? null : Number(row.DWJZ),
    dayPct: row.JZZZL === '' || row.JZZZL === undefined ? null : Number(row.JZZZL),
    subscribe: row.SGZT ?? '',
    redeem: row.SHZT ?? '',
  }
}

/**
 * Project tomorrow's position from today's shares and the daily buy plan.
 * The share count is exact arithmetic; the market value is not knowable, so it
 * is reported at three NAV scenarios instead of one guess.
 * @param fund the resolved fund record.
 * @returns the plan block, or null when nothing is bought.
 */
function buildPlan(fund) {
  const amount = Number(fund.dailyBuy) || 0
  if (amount <= 0 || typeof fund.nav !== 'number' || fund.nav <= 0) return null
  const feeRate = Number(fund.feeRate) || 0
  const net = amount * (1 - feeRate)
  const added = net / fund.nav
  const sharesNext = fund.shares + added
  return {
    amount: Number(amount.toFixed(2)),
    feeRate,
    net: Number(net.toFixed(4)),
    added: Number(added.toFixed(4)),
    sharesNext: Number(sharesNext.toFixed(4)),
    confirmDays: Number(fund.confirmDays) || 1,
    // Confirmation uses the NAV of the buy day; tomorrow's NAV is the unknown.
    scenarios: [-1, 0, 1].map(percent => ({
      percent,
      value: Number((sharesNext * fund.nav * (1 + percent / 100)).toFixed(2)),
    })),
  }
}

/**
 * Shares bought by a daily plan between its start date and the newest
 * published NAV. A day with no NAV (weekend, holiday) buys nothing, which is
 * exactly what a daily fixed-amount plan does.
 * @param fund the configured fund.
 * @param series full [timestamp, nav] history.
 * @param navDate newest published NAV day, `YYYY-MM-DD`.
 * @param today current Beijing day.
 * @returns accrued shares, cost and the number of buying days.
 */
function accruePurchases(fund, series, navDate, today) {
  const start = fund.startDate
  const amount = Number(fund.dailyBuy) || 0
  const feeRate = Number(fund.feeRate) || 0
  if (typeof start !== 'string' || start === '' || amount <= 0 || navDate === null) {
    return { shares: 0, cost: 0, days: 0 }
  }
  let shares = 0
  let cost = 0
  let days = 0
  for (const [timestamp, nav] of series) {
    const day = dayOf(timestamp)
    if (day < start || day > navDate || day > today) continue
    if (!(typeof nav === 'number' && nav > 0)) continue
    shares += (amount * (1 - feeRate)) / nav
    cost += amount
    days += 1
  }
  return { shares, cost, days }
}

/**
 * Build the whole payload for the panel.
 * @param funds configured positions.
 * @returns the JSON body served on the route.
 */
async function buildPayload(funds) {
  const today = dayOf(Date.now())
  const records = await Promise.all(
    funds.map(async fund => {
      const baseShares = Number(fund.baseShares ?? fund.shares) || 0
      const baseCost = Number(fund.baseCost ?? fund.cost) || 0
      const startDate = typeof fund.startDate === 'string' ? fund.startDate : null
      const startsIn =
        startDate === null
          ? 0
          : Math.round(
              (Date.parse(`${startDate}T00:00:00+08:00`) - Date.parse(`${today}T00:00:00+08:00`)) / 86400000,
            )
      try {
        const [js, status] = await Promise.all([fetchFundJs(fund.code), fetchFundStatus(fund.code).catch(() => ({}))])
        const nav = status.nav ?? js.nav
        const navDate = status.date ?? js.navAt
        const accrual = accruePurchases({ ...fund, startDate }, js.fullSeries ?? js.series, navDate, today)
        // Manual buys reported in the panel chat: confirmed shares when given,
        // otherwise derived from the amount at the latest known NAV.
        const manual = Array.isArray(fund.purchases) ? fund.purchases : []
        const manualCost = manual.reduce((sum, purchase) => sum + (Number(purchase.amount) || 0), 0)
        const manualShares = manual.reduce((sum, purchase) => {
          const fixed = Number(purchase.shares)
          if (Number.isFinite(fixed) && fixed > 0) return sum + fixed
          const amount = Number(purchase.amount) || 0
          const price = Number(purchase.nav) > 0 ? Number(purchase.nav) : nav
          const fee = Number(fund.feeRate) || 0
          return price > 0 ? sum + (amount * (1 - fee)) / price : sum
        }, 0)
        const shares = Number((baseShares + accrual.shares + manualShares).toFixed(4))
        const cost = Number((baseCost + accrual.cost + manualCost).toFixed(2))
        const value = nav === null ? null : Number((nav * shares).toFixed(2))
        const pnl = value === null || cost <= 0 ? null : Number((value - cost).toFixed(2))
        const record = {
          code: fund.code,
          name: js.name || fund.name || fund.code,
          short: fund.short ?? '',
          shares,
          baseShares,
          baseCost,
          accruedShares: Number(accrual.shares.toFixed(4)),
          accruedCost: Number(accrual.cost.toFixed(2)),
          accruedDays: accrual.days,
          manualShares: Number(manualShares.toFixed(4)),
          manualCost: Number(manualCost.toFixed(2)),
          purchases: manual,
          cost,
          since: fund.since ?? null,
          startDate,
          startsIn,
          pendingStart: startsIn > 0,
          dailyBuy: Number(fund.dailyBuy) || 0,
          feeRate: Number(fund.feeRate) || 0,
          confirmDays: Number(fund.confirmDays) || 1,
          role: fund.role ?? '',
          series: js.series,
          nav,
          navAt: status.date ?? js.navAt,
          prevNav: js.prevNav ?? null,
          prevNavAt: js.prevNavAt ?? null,
          dayPct: status.dayPct ?? null,
          subscribe: status.subscribe ?? '',
          redeem: status.redeem ?? '',
          value,
          pnl,
          pnlPct: pnl === null || cost <= 0 ? null : Number(((pnl / cost) * 100).toFixed(2)),
          // P&L on the latest published NAV day = shares × (NAV_t − NAV_{t−1}).
          // Using the rounded percentage instead would drift from the app.
          dayPnl:
            typeof nav === 'number' && typeof js.prevNav === 'number' && shares > 0
              ? Number((shares * (nav - js.prevNav)).toFixed(2))
              : null,
          // Peak-to-trough drawdown over the holding window (or all history when
          // the buy date is unknown); the page turns red at −50%.
          maxDd: (() => {
            const since = fund.since ?? null
            const window = since === null ? js.series : js.series.filter(point => dayOf(point[0]) >= since)
            return window.length > 1 ? maxDrawdown(window.map(point => point[1])) : null
          })(),
          ok: true,
        }
        record.plan = buildPlan(record)
        return record
      } catch (error) {
        return {
          code: fund.code,
          name: fund.name || fund.code,
          shares: baseShares,
          cost: baseCost,
          dailyBuy: Number(fund.dailyBuy) || 0,
          role: fund.role ?? '',
          ok: false,
          error: String(error?.message ?? error),
        }
      }
    }),
  )

  const totalValue = records.reduce((sum, fund) => sum + (typeof fund.value === 'number' ? fund.value : 0), 0)
  const totalCost = records.reduce((sum, fund) => sum + (fund.shares > 0 ? fund.cost : 0), 0)
  const dailyBudget = records.reduce((sum, fund) => sum + (Number(fund.dailyBuy) || 0), 0)
  const breached = records.filter(
    fund =>
      fund.ok === true &&
      fund.shares > 0 &&
      ((typeof fund.pnlPct === 'number' && fund.pnlPct <= RED_ALERT_PCT) ||
        (typeof fund.maxDd === 'number' && fund.maxDd <= RED_ALERT_PCT)),
  )
  const brief = await readJson(BRIEF_PATH)

  return {
    version: PAYLOAD_VERSION,
    ok: true,
    generatedAt: new Date().toISOString(),
    totalValue: Number(totalValue.toFixed(2)),
    totalCost: Number(totalCost.toFixed(2)),
    totalPnl: totalCost > 0 ? Number((totalValue - totalCost).toFixed(2)) : null,
    dailyBudget: Number(dailyBudget.toFixed(2)),
    alert: { red: breached.length > 0, breached: breached.map(fund => fund.code) },
    brief,
    funds: records,
    // Enough for the Client to show first-run guidance instead of empty charts.
    setup: { dataDir: DATA_DIR, holdings: HOLDINGS_PATH, funds: records.length },
  }
}

/**
 * Load the editable ledger from the user's data directory.
 * @param config the plugin row config.
 * @returns normalized fund entries.
 */
async function loadFunds(config) {
  let entries = null
  let purchases = []
  if (Array.isArray(config?.funds) && config.funds.length > 0) {
    entries = config.funds
  } else {
    try {
      const text = await readText(HOLDINGS_PATH)
      const parsed = JSON.parse(text)
      if (Array.isArray(parsed?.funds)) entries = parsed.funds
      // Manual buys the user reports in the panel chat. Each entry is
      // { id, date, code, amount, shares, note }; invalid entries are ignored
      // instead of breaking the whole ledger.
      if (Array.isArray(parsed?.purchases)) {
        purchases = parsed.purchases.filter(
          entry =>
            entry &&
            typeof entry.code === 'string' &&
            /^\d{6}$/.test(entry.code) &&
            Number.isFinite(Number(entry.amount)) &&
            Number(entry.amount) > 0,
        )
      }
    } catch {
      entries = null
    }
  }
  const list = entries ?? []
  return list
    .filter(entry => typeof entry?.code === 'string' && /^\d{6}$/.test(entry.code))
    .map(entry => ({
      code: entry.code,
      name: entry.name ?? '',
      short: typeof entry.short === 'string' ? entry.short : '',
      baseShares: Number(entry.baseShares ?? entry.shares) || 0,
      baseCost: Number(entry.baseCost ?? entry.cost) || 0,
      since: typeof entry.since === 'string' ? entry.since : null,
      startDate: typeof entry.startDate === 'string' ? entry.startDate : null,
      dailyBuy: Number(entry.dailyBuy) || 0,
      feeRate: Number(entry.feeRate) || 0,
      confirmDays: Number(entry.confirmDays) || 1,
      role: entry.role ?? '',
      purchases: purchases.filter(purchase => purchase.code === entry.code),
    }))
}

/** Services this plugin needs before it activates. */
export const inject = ['webServer', 'agents']

/**
 * Host plugin body: register the read-only data route.
 * @param ctx the plugin context.
 * @param config the plugin row config.
 */
export function apply(ctx, config) {
  let cache = null
  let cachedAt = 0
  let inflight = null

  // A row config may point this instance at its own data directory, so two
  // dashboards (or a demo beside the real one) never share one ledger.
  if (typeof config?.dataDir === 'string' && config.dataDir.trim() !== '') {
    DATA_DIR = config.dataDir.trim()
    HOLDINGS_PATH = join(DATA_DIR, 'holdings.json')
    BRIEF_PATH = join(DATA_DIR, 'brief.json')
    dataReady = null
  }

  const fresh = () => cache !== null && Date.now() - cachedAt < CACHE_TTL_MS

  async function payload(force = false) {
    if (!force && fresh()) return cache
    if (inflight !== null) return await inflight
    inflight = ensureData()
      .then(() => loadFunds(config))
      .then(funds => buildPayload(funds))
      .then(body => {
        // A refresh where every fund failed keeps the last good payload instead
        // of replacing it with an error screen.
        if (!body.funds.some(fund => fund.ok) && cache !== null && cache.funds.some(fund => fund.ok)) {
          return { ...cache, stale: true }
        }
        cache = body
        cachedAt = Date.now()
        return body
      })
      .catch(error => ({
        ok: false,
        error: String(error?.message ?? error),
        generatedAt: new Date().toISOString(),
        funds: [],
      }))
      .finally(() => {
        inflight = null
      })
    return await inflight
  }

  // ---- Panel chat bridge -------------------------------------------------
  // The panel answers from its OWN agent. It used to call followup() on the
  // user's live session, which wrote panel-authored messages into that
  // conversation and could leave malformed role entries behind (the session log
  // shows role-repair backups from 2026-12-04) — that is what took the chat
  // window down after a question. A separate agent keeps the user's session
  // read-only from this plugin's point of view.

  /** Reused side agent; disposed after SIDE_TTL_MS of idleness. */
  let sideHandle = null
  let sideAgent = null
  let sideIdleAt = 0
  let sideBusy = false
  let sideTimer = null
  const SIDE_TTL_MS = 10 * 60 * 1000
  const SIDE_TIMEOUT_MS = 120 * 1000

  /** Re-arm the idle disposal timer; the side agent never outlives its window. */
  function armSideTimer() {
    if (sideTimer !== null) clearTimeout(sideTimer)
    sideTimer = setTimeout(() => {
      void disposeSide()
    }, SIDE_TTL_MS)
  }

  /** First-message briefing for the side agent: what it may read and write. */
  const SIDE_PREFACE = [
    '你是「基金看板」里的问答助手。',
    `用户的账本在 ${HOLDINGS_PATH}，可选的日报/周报在 ${BRIEF_PATH}，数据接口是 ${ROUTE_PATH}。`,
    '你的会话没有文件读写工具，读不到也改不了这些文件；不要假装读过或记上了。',
    '用户报手动买入时，让他用命令 /buy 代码 金额 [份额]（例：/buy 013171 100 222.22），查看用 /list，删错用 /del 编号；这三条由 Host 直接写入并回执。',
    '用户要求改看板界面时，不要直接改 client.js：先说清改哪里、改成什么样，等用户确认后由主会话执行。',
    '回答控制在 5 句以内，先给结论。不要复述这份说明。',
  ].join('')

  /**
   * Tear the side agent down and forget it.
   * @returns nothing.
   */
  async function disposeSide() {
    const handle = sideHandle
    sideHandle = null
    sideAgent = null
    sideIdleAt = 0
    if (sideTimer !== null) {
      clearTimeout(sideTimer)
      sideTimer = null
    }
    if (handle) {
      try {
        await handle.dispose?.()
      } catch {
        // a failed teardown must not block the next question
      }
    }
  }

  /**
   * Model route of the session the panel belongs to.
   * @param agent the live agent, when one was found.
   * @returns `{ provider, model }`, or null.
   */
  function modelRouteOf(agent) {
    try {
      const route = agent?.model?.current?.()
      if (route && typeof route.provider === 'string' && typeof route.model === 'string') {
        return { provider: route.provider, model: route.model }
      }
    } catch {
      // fall through
    }
    return null
  }

  /**
   * The side agent, created on first use and reused while warm.
   * @param route the model route to create it with.
   * @returns `{ agent, fresh }`.
   */
  async function ensureSide(route) {
    const now = Date.now()
    if (sideAgent !== null && now - sideIdleAt < SIDE_TTL_MS) return { agent: sideAgent, fresh: false }
    await disposeSide()
    const options = {}
    if (route !== null) options.agentOptions = { provider: route.provider, model: route.model }
    const handle = await ctx.agents.create(options)
    sideHandle = handle
    sideAgent = handle?.agent ?? handle
    sideIdleAt = Date.now()
    armSideTimer()
    return { agent: sideAgent, fresh: true }
  }

  /**
   * Compact transcript of earlier panel turns, for a freshly created agent.
   * @param history `{ role, text }` rows from the client's persisted log.
   * @returns a prompt block, or an empty string.
   */
  function buildTranscript(history) {
    if (!Array.isArray(history) || history.length === 0) return ''
    const lines = []
    let budget = 1600
    for (const row of history.slice(-10)) {
      const text = String(row?.text ?? '').replace(/\s+/g, ' ').trim()
      if (text === '') continue
      const line = `${row?.role === 'user' ? '用户' : '助手'}：${text}`
      if (line.length > budget) break
      budget -= line.length
      lines.push(line)
    }
    if (lines.length === 0) return ''
    return `\n\n【此前的面板对话，供参考】\n${lines.join('\n')}\n【以上是历史，下面是新问题】`
  }

  /**
   * Ask the side agent one question and wait for its answer.
   * @param text the question.
   * @param sessionId the panel's Session id, used only to pick the model route.
   * @param history earlier panel turns, replayed only into a fresh agent.
   * @returns the answer text.
   */
  async function askSideAgent(text, sessionId, history = []) {
    if (sideBusy) throw new Error('上一条还在回答，等它结束再发')
    sideBusy = true
    try {
      const route = modelRouteOf(agentFor(sessionId))
      const { agent, fresh } = await ensureSide(route)
      const before = (sessionEvents(agent) ?? []).length
      // A warm agent already has the thread; a fresh one (first question or
      // after the idle teardown) gets the panel's persisted history back.
      const transcript = fresh ? buildTranscript(history) : ''
      const prompt = fresh ? `${SIDE_PREFACE}${transcript}\n\n${text}` : text
      agent.followup({ content: [{ type: 'text', text: prompt }], source: { kind: 'fund-panel-panel' } })
      let timedOut = false
      await Promise.race([
        agent.whenIdle(),
        new Promise(resolve => {
          setTimeout(() => {
            timedOut = true
            resolve()
          }, SIDE_TIMEOUT_MS)
        }),
      ])
      sideIdleAt = Date.now()
      armSideTimer()
      if (timedOut) {
        try {
          agent.cancel?.({ kind: 'user' })
        } catch {
          // cancellation is best effort
        }
        throw new Error('回答超时（120 秒），换个问法或稍后再试')
      }
      const events = (sessionEvents(agent) ?? []).slice(before)
      const reply = [...events].reverse().map(assistantTextOf).find(value => value !== null) ?? null
      if (reply === null) throw new Error('模型没有返回内容')
      return reply
    } finally {
      sideBusy = false
    }
  }

  /**
   * POST /ask: `{ text, sessionId }` in, `{ ok, reply, elapsedMs }` out.
   * @param request the incoming request.
   * @param response the outgoing response.
   */
  async function askHandler(request, response) {
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type',
      'access-control-allow-methods': 'POST, OPTIONS',
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, cors)
      response.end()
      return
    }
    let result
    const started = Date.now()
    try {
      if (request.method !== 'POST') throw new Error('METHOD_NOT_ALLOWED')
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      const text = String(body?.text ?? '').trim()
      if (text === '') throw new Error('EMPTY_QUESTION')
      // Ledger commands mutate holdings.json deterministically instead of
      // asking a model to edit a file: the arithmetic must not be guessed.
      const ledger = await runLedgerCommand(text)
      const reply =
        ledger !== null
          ? ledger
          : await askSideAgent(text, String(body?.sessionId ?? ''), Array.isArray(body?.history) ? body.history : [])
      result = { ok: true, reply, ledger: ledger !== null, elapsedMs: Date.now() - started }
    } catch (error) {
      result = {
        ok: false,
        error: String(error?.message ?? error),
        elapsedMs: Date.now() - started,
      }
    }
    response.writeHead(200, { ...cors, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    response.end(JSON.stringify(result))
  }

  /**
   * The session event log of an agent, when the handle exposes one.
   * @param agent the live agent.
   * @returns the events array, or null.
   */
  function sessionEvents(agent) {
    const session = agent?.session
    if (!session) return null
    for (const name of ['snapshotEvents', 'ownEvents']) {
      const reader = session[name]
      if (typeof reader !== 'function') continue
      try {
        const events = reader.call(session)
        if (Array.isArray(events)) return events
      } catch {
        // fall through to the next accessor
      }
    }
    if (Array.isArray(session.events)) return session.events
    const logEvents = session.log?.events
    if (Array.isArray(logEvents)) return logEvents
    return null
  }

  /**
   * Assistant text carried by one session event, or null.
   * @param event the session event.
   * @returns the text.
   */
  function assistantTextOf(event) {
    if (!event || typeof event !== 'object') return null
    if (event.type !== 'assistant/message' && event.type !== 'assistant') return null
    const message = event.data?.message ?? event.payload?.message ?? null
    const content =
      message?.content ?? event.data?.content ?? event.payload?.content ?? event.content
    if (typeof content === 'string') return content.trim() === '' ? null : content.trim()
    if (!Array.isArray(content)) return null
    const text = content
      .filter(block => block && block.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n')
      .trim()
    return text === '' ? null : text
  }

  /**
   * The session the user is actually talking to: the live agent holding the
   * highest event sequence. The panel reuses it on purpose so questions and
   * answers stay in the normal conversation instead of a side channel.
   * @returns the agent, or null.
   */
  function liveAgent() {
    let best = null
    let bestSeq = -1
    for (const agent of ctx.agents.list?.() ?? []) {
      let seq = -1
      try {
        const value = agent?.session?.seq
        seq = typeof value === 'function' ? value.call(agent.session) : typeof value === 'number' ? value : -1
      } catch {
        seq = -1
      }
      if (seq > bestSeq) {
        bestSeq = seq
        best = agent
      }
    }
    return best
  }

  /**
   * Resolve the agent a panel request belongs to.
   * @param sessionId the Session id the panel reported, when it had one.
   * @returns the agent, or null.
   */
  function agentFor(sessionId) {
    if (typeof sessionId === 'string' && sessionId !== '') {
      try {
        const named = ctx.agents.get?.(sessionId)
        if (named) return named
      } catch {
        // fall through to the live heuristic
      }
    }
    return liveAgent()
  }

  /**
   * Apply one mutation to holdings.json atomically and drop the payload cache.
   * @param mutate receives the parsed document and returns the command result.
   * @returns the mutator's result.
   */
  async function mutateHoldings(mutate) {
    await ensureData()
    const doc = JSON.parse(await readText(HOLDINGS_PATH))
    if (!Array.isArray(doc.purchases)) doc.purchases = []
    const result = mutate(doc)
    doc.version = Number(doc.version ?? 1) + 1
    const tmp = `${HOLDINGS_PATH}.tmp`
    await writeFileAsync(tmp, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
    await rename(tmp, HOLDINGS_PATH)
    cache = null
    cachedAt = 0
    return result
  }

  /**
   * Display name of a tracked fund.
   * @param doc the holdings document.
   * @param code the fund code.
   * @returns the name, or the code.
   */
  function fundName(doc, code) {
    const entry = (doc.funds ?? []).find(fund => fund.code === code)
    return entry?.name ?? code
  }

  /**
   * Record one buy. Shares stay optional so the Host can derive them from the
   * confirmed NAV when the user only knows how much money left the account.
   * @param doc the holdings document.
   * @param input the parsed command.
   * @returns the confirmation text.
   */
  function recordPurchase(doc, input) {
    const code = input.code
    if (!(doc.funds ?? []).some(fund => fund.code === code)) {
      throw new Error(`没有跟踪 ${code}，先在 holdings.json 的 funds 里加这一只`)
    }
    const amount = Number(input.amount)
    if (!Number.isFinite(amount) || amount <= 0) throw new Error('金额要是正数')
    const today = dayOf(Date.now())
    const sameDay = doc.purchases.filter(item => item.date === today).length
    const id = `p-${today.replace(/-/g, '')}-${sameDay + 1}`
    const entry = { id, date: input.date ?? today, code, amount: Number(amount.toFixed(2)) }
    if (Number.isFinite(Number(input.shares)) && Number(input.shares) > 0) {
      entry.shares = Number(Number(input.shares).toFixed(4))
    }
    if (Number.isFinite(Number(input.nav)) && Number(input.nav) > 0) entry.nav = Number(input.nav)
    entry.note = input.note ?? '手动买入'
    doc.purchases.push(entry)
    const sharesText = entry.shares ? `${entry.shares} 份` : '份额按最新净值自动折算'
    return `已记账：${fundName(doc, code)} ${code} ${entry.amount.toFixed(2)} 元 · ${sharesText} · 编号 ${id}（改/删：/del ${id}）`
  }

  /**
   * One /list, /del or /buy command, or null when the text is a normal question.
   * @param text the message.
   * @returns the reply text, or null.
   */
  async function runLedgerCommand(text) {
    const trimmed = text.trim()
    if (trimmed === '') return null
    if (trimmed === '/list') {
      const doc = JSON.parse(await readText(HOLDINGS_PATH))
      const rows = Array.isArray(doc.purchases) ? doc.purchases : []
      if (rows.length === 0) return 'purchases 还是空的。记一笔：/buy 013171 100'
      return rows
        .map(row => `${row.date} ${fundName(doc, row.code)} ${row.code} ${row.amount} 元${row.shares ? ` / ${row.shares} 份` : ''} · ${row.id}`)
        .join('\n')
    }
    const del = trimmed.match(/^\/(?:del|delete|undo)\s+(\S+)$/i)
    if (del) {
      const id = del[1]
      const removed = await mutateHoldings(doc => {
        const index = doc.purchases.findIndex(row => row.id === id)
        if (index < 0) throw new Error(`没有 ${id} 这条记录`)
        const [row] = doc.purchases.splice(index, 1)
        return row
      })
      return `已删除：${removed.id} · ${removed.code} ${removed.amount} 元，这笔不再计入持仓`
    }
    const buy = trimmed.match(/^\/buy\s+(\d{6})\s+([\d.]+)(?:\s+([\d.]+))?(?:\s+([\d.]+))?/i)
    if (buy) {
      const [, code, amount, shares, nav] = buy
      return mutateHoldings(doc => recordPurchase(doc, { code, amount, shares, nav }))
    }
    // Natural phrasing: "我买了 100 元 013171" / "12-05 手动买了 500 元恒生互联网".
    const codeHit = trimmed.match(/\b(\d{6})\b/)
    if (codeHit && /(买了|买入|申购|加仓|补了|手动买)/.test(trimmed)) {
      const money = trimmed.match(/([\d.]+)\s*元/)
      if (money) {
        return mutateHoldings(doc => recordPurchase(doc, { code: codeHit[1], amount: money[1] }))
      }
    }
    return null
  }

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: ROUTE_PATH,
        resource: async request => {
          // `?refresh=1` is the panel's publish-time poll (20:00 / 24:00); it
          // must bypass the TTL, otherwise a 19:58 fetch would mask the update.
          let force = false
          try {
            force = new URL(request.url).searchParams.get('refresh') === '1'
          } catch {
            force = false
          }
          const body = await payload(force)
          return new Response(JSON.stringify(body), {
            status: 200,
            headers: {
              'content-type': 'application/json; charset=utf-8',
              'cache-control': 'no-store',
              // The Desktop window may load over file://, which makes this a
              // cross-origin read; the payload is public market data.
              'access-control-allow-origin': '*',
            },
          })
        },
      }),
    'fund-panel: data route',
  )

  ctx.effect(
    () => ctx.webServer.register({ kind: 'exact', path: ASK_PATH, handler: askHandler }),
    'fund-panel: ask route',
  )

  ctx.effect(
    () => () => {
      void disposeSide()
    },
    'fund-panel: side agent cleanup',
  )
}



