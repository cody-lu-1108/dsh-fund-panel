/**
 * Weekly statistical snapshot for every fund in the ledger.
 *
 * Prints one JSON object: per-fund week-over-week returns, volatility,
 * drawdown, and the cross-fund correlation matrix. It is the deterministic half
 * of a weekly note — prose is written elsewhere, numbers come from here so they
 * cannot drift.
 *
 * Usage: node weekly-stats.mjs [--data-dir=<dir>] [--json]
 * The ledger defaults to $DSH_FUND_PANEL_DIR/holdings.json, else
 * ~/.dsh-fund-panel/holdings.json.
 */

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/** Data directory, in the same order the Host plugin resolves it. */
function dataDir() {
  const fromArg = process.argv.find(token => token.startsWith('--data-dir='))
  if (fromArg) return fromArg.slice(11)
  const env = process.env.DSH_FUND_PANEL_DIR
  if (typeof env === 'string' && env.trim() !== '') return env.trim()
  return join(homedir(), '.dsh-fund-panel')
}

/** Ledger funds, or an informative failure. */
async function loadFunds() {
  const path = join(dataDir(), 'holdings.json')
  let doc
  try {
    doc = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    throw new Error(`读不到账本 ${path}：${error.message}`)
  }
  const funds = Array.isArray(doc?.funds) ? doc.funds : []
  return funds.filter(fund => typeof fund?.code === 'string' && /^\d{6}$/.test(fund.code))
}

/** GET text with a timeout and retries. */
async function getText(url) {
  let lastError = null
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20000)
    try {
      const response = await fetch(url, { headers: { 'user-agent': UA }, signal: controller.signal })
      if (!response.ok) throw new Error('HTTP ' + response.status)
      return await response.text()
    } catch (error) {
      lastError = error
      await new Promise(resolve => setTimeout(resolve, 700))
    } finally {
      clearTimeout(timer)
    }
  }
  throw lastError ?? new Error('request failed')
}

/** Extract [dayMs, nav] pairs from the Eastmoney bundle. */
function parseSeries(source) {
  const at = source.indexOf('Data_netWorthTrend')
  if (at < 0) return []
  const start = source.indexOf('[', at)
  const end = source.indexOf('];', start)
  const raw = JSON.parse(source.slice(start, end + 1))
  return raw.filter(point => typeof point.y === 'number').map(point => [point.x, point.y])
}

/** Beijing calendar day for a midnight-Beijing timestamp. */
const DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
const dayOf = ts => DAY.format(new Date(ts))

/** Cumulative return over a slice of NAVs. */
function cumulative(values) {
  if (values.length < 2) return null
  return (values[values.length - 1] / values[0] - 1) * 100
}

/** Stdev of daily log returns, in percent. */
function dailyVol(values) {
  if (values.length < 3) return null
  const returns = []
  for (let index = 1; index < values.length; index += 1) returns.push(Math.log(values[index] / values[index - 1]))
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length
  const variance = returns.reduce((a, b) => a + (b - mean) ** 2, 0) / (returns.length - 1)
  return Math.sqrt(variance) * 100
}

/** Max peak-to-trough drawdown in percent. */
function maxDrawdown(values) {
  let peak = -Infinity
  let worst = 0
  for (const value of values) {
    if (value > peak) peak = value
    const drawdown = (value / peak - 1) * 100
    if (drawdown < worst) worst = drawdown
  }
  return worst
}

/** Pearson correlation of two return arrays. */
function correlation(a, b) {
  const n = Math.min(a.length, b.length)
  if (n < 10) return null
  const x = a.slice(-n)
  const y = b.slice(-n)
  const mx = x.reduce((sum, value) => sum + value, 0) / n
  const my = y.reduce((sum, value) => sum + value, 0) / n
  let numerator = 0
  let dx = 0
  let dy = 0
  for (let index = 0; index < n; index += 1) {
    numerator += (x[index] - mx) * (y[index] - my)
    dx += (x[index] - mx) ** 2
    dy += (y[index] - my) ** 2
  }
  if (dx === 0 || dy === 0) return null
  return numerator / Math.sqrt(dx * dy)
}

/** Daily log returns keyed by day, so funds can be aligned. */
function returnsByDay(series) {
  const map = new Map()
  for (let index = 1; index < series.length; index += 1) {
    map.set(dayOf(series[index][0]), Math.log(series[index][1] / series[index - 1][1]))
  }
  return map
}

const funds = await loadFunds()
if (funds.length === 0) {
  console.error(`账本里没有基金（${join(dataDir(), 'holdings.json')}）。先在 funds 里加一只再跑。`)
  process.exit(2)
}

const results = []
for (const fund of funds) {
  try {
    const text = await getText(`https://fund.eastmoney.com/pingzhongdata/${fund.code}.js`)
    const series = parseSeries(text)
    const navs = series.map(point => point[1])
    const days = series.map(point => dayOf(point[0]))
    results.push({
      code: fund.code,
      label: fund.short || fund.name || fund.code,
      ok: true,
      lastDay: days[days.length - 1],
      nav: navs[navs.length - 1],
      thisWeekPct: cumulative(navs.slice(-5)),
      lastWeekPct: cumulative(navs.slice(-10, -5)),
      vol20dPct: dailyVol(navs.slice(-21)),
      vol60dPct: dailyVol(navs.slice(-61)),
      maxDd60d: maxDrawdown(navs.slice(-61)),
      maxDdAll: maxDrawdown(navs),
      rets: returnsByDay(series),
    })
  } catch (error) {
    results.push({ code: fund.code, label: fund.short || fund.name || fund.code, ok: false, error: String(error?.message ?? error) })
  }
}

const live = results.filter(row => row.ok)
const corr = {}
for (let i = 0; i < live.length; i += 1) {
  for (let j = i + 1; j < live.length; j += 1) {
    const a = live[i]
    const b = live[j]
    const common = [...a.rets.keys()].filter(day => b.rets.has(day)).slice(-60)
    corr[`${a.code}/${b.code}`] = correlation(
      common.map(day => a.rets.get(day)),
      common.map(day => b.rets.get(day)),
    )
  }
}

const round = value => (typeof value === 'number' ? Number(value.toFixed(2)) : value)
const output = {
  asOf: new Date().toISOString(),
  dataDir: dataDir(),
  funds: results.map(({ rets, ...rest }) => {
    const clean = {}
    for (const [key, value] of Object.entries(rest)) clean[key] = round(value)
    return clean
  }),
  correlation60d: Object.fromEntries(Object.entries(corr).map(([key, value]) => [key, round(value)])),
}

process.stdout.write(JSON.stringify(output, null, 2) + '\n')
