/**
 * dsh-plugin-tower —— Host half.
 *
 * 职责只有两件，且都不缓存：
 *   1. GET  /dsh-tower/api           —— 实时读「在飞航班」快照（全机，不只本会话）
 *   2. POST /dsh-tower/api           —— 三个由人显式触发的动作：目标 暂停/继续/完成、
 *                                       后台作业终止、定时任务立即执行
 *
 * 设计约束（第一性原理：值守面板必须比它监视的对象更可靠）：
 *   - 只读服务、只读投影。除了用户点击的三个动作，不改任何状态。
 *   - 任何宿主服务缺失都降级成空数组，绝不让面板把宿主带崩。
 *   - 数据在 Host 进程里现取现序列化，不落盘、不出网、不留副本。
 */

import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { userInfo, hostname, homedir } from 'node:os'
import { mkdirSync, appendFileSync, readFileSync, writeFileSync, statSync, readdirSync, renameSync, existsSync } from 'node:fs'
import { join, resolve, isAbsolute } from 'node:path'
import { rejectUntrusted } from './lib/admission.js'

const API_PREFIX = '/dsh-tower/api'

/** 从安装目录的 manifest 读版本：诊断信息必须和实际装的那份一致，不能硬编码。 */
const PLUGIN_VERSION = (() => {
  try {
    return String(createRequire(import.meta.url)('./package.json').version || '0.0.0')
  } catch {
    return '0.0.0'
  }
})()

/** 日志尾部的硬上限：一次最多取 8KB，返回文本再截 20k 字符（双保险）。 */
const MAX_TAIL_BYTES = 8000

/**
 * 本次运行内的处置记录。只记「人点过且成功」的动作，不推测、不补记。
 * 内存 ring：重启即清空——所以 UI 上必须写「本次运行内」，不能伪装成审计日志。
 * 它是 L4 审计层的第一步：事件源已经存在，后续只需落盘 + 哈希链。
 */
/** 已收场会话：一次最多扫描 8 个、缓存按持久化 revision 失效。 */
const CLOSED_LIMIT = 8
const closedCache = new Map()

/** 作业历史：默认最近 24h、最多 20 条，扫描最多 12 个会话；按持久化 revision 缓存。 */
const HISTORY_LIMIT = 20
const HISTORY_WINDOW_MS = 24 * 60 * 60 * 1000
const HISTORY_SCAN_SESSIONS = 12

/** 本周小结：最近 7 天、最多扫描 60 个会话（只读，按 revision 缓存），宁可多扫也别漏掉一周里的作业。 */
const WEEK_SCAN_SESSIONS = 60
const WEEK_SPAN_MS = 7 * 24 * 60 * 60 * 1000

/** 「有目标在跑、但这么久没有事件」→ 视为可能空转。20 分钟是保守值。 */
const IDLE_MS = 20 * 60 * 1000
/**
 * 「turn 还开着、但这么久没有提交事件」→ 视为可能假活/卡住。
 * 与 IDLE_MS 分开：那个是目标没在跑，这个是还在跑却没动静。
 * 10 分钟是折中：长时间构建/下载本来就安静，所以只报 waiting，不报 urgent。
 */
const STALL_MS = 10 * 60 * 1000
const historyCache = new Map()

const ACTION_HISTORY_LIMIT = 30
const actionHistory = []

function recordAction(entry) {
  actionHistory.push(entry)
  appendAudit(entry)
  if (actionHistory.length > ACTION_HISTORY_LIMIT) {
    actionHistory.splice(0, actionHistory.length - ACTION_HISTORY_LIMIT)
  }
}

function recentActions() {
  return actionHistory
    .slice(-20)
    .map((entry) => Object.assign({}, entry))
    .reverse()
}

/** 硬依赖：没有 HTTP 载体就没有面板。缺这个服务时插件不激活，而不是半死。 */
export const inject = ['webServer']

/** 取可选服务。未声明的服务属性访问在 cordis 代理上会抛，所以统一走 ctx.get。 */
function service(ctx, name) {
  try {
    if (typeof ctx.get === 'function') return ctx.get(name) ?? null
    return ctx[name] ?? null
  } catch {
    return null
  }
}

/**
 * 从一条会话事件流里复算「最后一个目标」。
 *
 * 事件契约来自 @deepseek-ai/dsh-goal 的构建产物（已读源码核实）：
 *   - `goal/change`：{ kind:'goal/change', version:1, operation, goal, roundsStarted, createdAt, updatedAt }
 *     其中 operation ∈ create|edit|pause|resume|complete|block，clear 时是 { cleared, clearedAt }
 *   - `user/message` 且 `data.source.kind === 'goal'`：轮次推进（source.round）
 *
 * 这里只做「按序取最后一次」的宽松折叠，不重放宿主的严格校验：
 * 持久化日志由宿主自己写入，合法日志在两种折叠下结果一致；非法日志我们宁可不显示也不猜。
 */
function readGoalFromEvents(events) {
  let goal = null
  let roundsStarted = 0
  let updatedAt = 0
  for (const event of events) {
    if (!event || typeof event.type !== 'string') continue
    if (event.type === 'goal/change') {
      const data = event.data || {}
      if (data.operation === 'clear') {
        goal = null
        roundsStarted = 0
        updatedAt = Number(data.clearedAt) || updatedAt
        continue
      }
      if (!data.goal || typeof data.goal !== 'object') continue
      goal = {
        id: String(data.goal.id || ''),
        revision: Number(data.goal.revision) || 0,
        objective: text(data.goal.objective, 200),
        phase: String(data.goal.phase || 'active'),
        maxGoalRounds: Number(data.goal.maxGoalRounds) || 0,
        blockedMessage: data.goal.blockedReason ? text(data.goal.blockedReason.message, 200) : '',
      }
      roundsStarted = Number(data.roundsStarted) || 0
      updatedAt = Number(data.updatedAt) || updatedAt
      continue
    }
    if (event.type === 'user/message' && event.data && event.data.source && event.data.source.kind === 'goal') {
      const round = Number(event.data.source.round) || 0
      if (round > roundsStarted) roundsStarted = round
      updatedAt = Number(event.time) || updatedAt
    }
  }
  if (goal === null) return null
  return Object.assign({}, goal, { roundsStarted, updatedAt })
}

/**
 * 已关闭会话的最后目标。只读打开持久化日志，不写、不激活、不 resume。
 * 只在面板展开「已收场」时按需调用，因此 4s 轮询完全不碰磁盘。
 */
async function collectClosedGoals(ctx, limit) {
  const persistence = service(ctx, 'sessionPersistence')
  if (
    !persistence ||
    typeof persistence.list !== 'function' ||
    typeof persistence.open !== 'function'
  ) {
    return { ok: false, error: '会话持久化服务不可用' }
  }
  const agentsSvc = service(ctx, 'agents')
  const liveIds = new Set(
    (attempt(() => (typeof agentsSvc?.list === 'function' ? agentsSvc.list() : []), []) || []).map((agent) =>
      String(agent && agent.id ? agent.id : ''),
    ),
  )
  const snaps = await persistence.list()
  if (!Array.isArray(snaps)) return { ok: false, error: '会话列表不可用' }
  const want = Math.max(1, Math.min(CLOSED_LIMIT, Number(limit) || CLOSED_LIMIT))
  const candidates = snaps
    .filter((snap) => snap && snap.header && !liveIds.has(String(snap.header.id)))
    .sort((a, b) => (Number(b.header.createdAt) || 0) - (Number(a.header.createdAt) || 0))
    .slice(0, want)

  const rows = []
  for (const snap of candidates) {
    const id = String(snap.header.id)
    const revision = String(snap.revision)
    const cached = closedCache.get(id)
    if (cached && cached.revision === revision) {
      if (cached.row && cached.row.goal) rows.push(cached.row)
      continue
    }
    let row = null
    try {
      const handle = await persistence.open(snap.header.id, 'read')
      try {
        const read = await handle.read()
        const events = read && Array.isArray(read.events) ? read.events : []
        row = {
          sessionId: id,
          cwdName: baseName(snap.header.cwd) || '未命名工作区',
          createdAt: Number(snap.header.createdAt) || 0,
          eventCount: events.length,
          goal: readGoalFromEvents(events),
        }
      } finally {
        if (handle && typeof handle.close === 'function') await handle.close()
      }
    } catch (error) {
      row = {
        sessionId: id,
        cwdName: baseName(snap.header.cwd) || '未命名工作区',
        createdAt: Number(snap.header.createdAt) || 0,
        eventCount: 0,
        goal: null,
        error: String(error && error.message ? error.message : error),
      }
    }
    if (closedCache.size > 200) closedCache.clear()
    closedCache.set(id, { revision, row })
    // 读失败也返回：否则「读不出来」会被伪装成「没有目标」
    if (row && (row.goal || row.error)) rows.push(row)
  }
  return { ok: true, closed: rows, scanned: candidates.length }
}

/**
 * 从会话事件流里重建作业记录：job/registered 建立，job/settled 收口，按 jobId 配对。
 *
 * 事件形状来自真实持久化日志的抽样（docs/verification.md §7.11）：
 *   job/registered { jobId, owner, kind, label, startedAt, toolCall }
 *   job/settled    { …同上…, finishedAt, status:'completed'|'killed'|'failed', cause, detail }
 */
function readJobsFromEvents(events) {
  const byId = new Map()
  for (const event of events) {
    if (!event || (event.type !== 'job/registered' && event.type !== 'job/settled')) continue
    const data = event.data || {}
    const jobId = String(data.jobId || '')
    if (jobId.length === 0) continue
    const prev = byId.get(jobId) || {}
    const settled = event.type === 'job/settled'
    byId.set(
      jobId,
      Object.assign({}, prev, {
        jobId,
        label: text(data.label, 120) || prev.label || '',
        kind: String(data.kind || prev.kind || ''),
        owner: String(data.owner || prev.owner || ''),
        startedAt: Number(data.startedAt) || prev.startedAt || 0,
        finishedAt: settled ? Number(data.finishedAt) || Number(event.time) || 0 : prev.finishedAt || 0,
        status: settled ? String(data.status || 'completed') : prev.status || 'running',
        cause: settled ? String(data.cause || '') : prev.cause || '',
        detail: settled ? text(data.detail, 160) : prev.detail || '',
      }),
    )
  }
  return Array.from(byId.values()).map((job) =>
    job.status === 'completed' && isJobFailure(job) ? Object.assign({}, job, { status: 'failed' }) : job,
  )
}

/**
 * 产出捕获：从会话事件里认「写过的文件」与「交付出去的产物」。
 *
 * 只认成功落地的文件写入类调用，不猜、不扫盘：
 *   tool/call   name ∈ write | edit | apply_patch | str_replace_editor | present
 *   tool/result message.toolCallId 配对；message.isError === true 的不算
 * 相对路径按会话 cwd 解析；apply_patch 只取 Add / Update / Move to，删除不算产出。
 * 只看最近 OUTPUT_SCAN_EVENTS 条事件：轮询每 4s 一次，不能把长会话全量翻一遍。
 */
const OUTPUT_SCAN_EVENTS = 600
const OUTPUT_LIMIT = 12
const OUTPUT_KIND_LABELS = { write: '写入', edit: '编辑', patch: '补丁', present: '交付' }

function patchPathsOf(input) {
  const paths = []
  let updatedAt = -1
  for (const line of String(input || '').split('\n')) {
    const add = /^\*\*\* Add File:\s*(.+?)\s*$/.exec(line)
    if (add) {
      paths.push(add[1])
      updatedAt = -1
      continue
    }
    const update = /^\*\*\* Update File:\s*(.+?)\s*$/.exec(line)
    if (update) {
      paths.push(update[1])
      updatedAt = paths.length - 1
      continue
    }
    const move = /^\*\*\* Move to:\s*(.+?)\s*$/.exec(line)
    if (move) {
      // 「Update File A」紧跟「Move to B」= 改名：产出是 B，A 不再单列。
      if (updatedAt >= 0) {
        paths[updatedAt] = move[1]
        updatedAt = -1
      } else {
        paths.push(move[1])
      }
      continue
    }
    if (/^\*\*\* (?:Delete File|End Patch)/.test(line)) updatedAt = -1
  }
  return paths
}

function parseArgs(rawArgs) {
  if (rawArgs && typeof rawArgs === 'object') return rawArgs
  if (typeof rawArgs !== 'string' || rawArgs.length === 0) return null
  try {
    const parsed = JSON.parse(rawArgs)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function outputPathsOfCall(name, rawArgs) {
  const args = parseArgs(rawArgs)
  const paths = []
  if (name === 'present') {
    const files = args && Array.isArray(args.files) ? args.files : []
    for (const file of files) if (file && typeof file.path === 'string') paths.push({ path: file.path, kind: 'present' })
    return paths
  }
  if (name === 'write' || name === 'edit') {
    if (args && typeof args.file_path === 'string') paths.push({ path: args.file_path, kind: name === 'write' ? 'write' : 'edit' })
    return paths
  }
  if (name === 'str_replace_editor') {
    const command = args && typeof args.command === 'string' ? args.command : ''
    if (args && typeof args.path === 'string' && (command === 'create' || command === 'str_replace' || command === 'insert')) {
      paths.push({ path: args.path, kind: 'edit' })
    }
    return paths
  }
  if (name === 'apply_patch') {
    const input = args && typeof args.input === 'string' ? args.input : ''
    for (const path of patchPathsOf(input)) paths.push({ path, kind: 'patch' })
    return paths
  }
  return paths
}

function resolveOutputPath(cwd, raw) {
  let value = String(raw || '').trim()
  if (value.length === 0) return ''
  if (value.startsWith('~/')) value = join(homedir(), value.slice(2))
  if (!isAbsolute(value)) {
    if (typeof cwd !== 'string' || cwd.length === 0) return ''
    value = resolve(cwd, value)
  }
  return value
}

function readOutputsFromEvents(events, cwd) {
  if (!Array.isArray(events) || events.length === 0) return []
  const calls = new Map()
  const outputs = new Map()
  for (const event of events) {
    if (!event || typeof event.type !== 'string') continue
    const data = event.data || {}
    if (event.type === 'tool/call') {
      const name = typeof data.name === 'string' ? data.name : ''
      if (!OUTPUT_TOOLS.has(name)) continue
      const callId = String(data.callId || '')
      if (callId.length === 0) continue
      calls.set(callId, { name, args: data.arguments, at: Number(event.time) || 0 })
      continue
    }
    if (event.type !== 'tool/result') continue
    const message = data.message || {}
    const callId = String(message.toolCallId || data.toolCallId || '')
    const call = calls.get(callId)
    if (!call) continue
    calls.delete(callId)
    if (message.isError === true || data.isError === true) continue
    const at = Number(event.time) || call.at || 0
    for (const entry of outputPathsOfCall(call.name, call.args)) {
      const full = resolveOutputPath(cwd, entry.path)
      if (full.length === 0) continue
      const prev = outputs.get(full)
      // 同一文件多次写入：保留最新时间；只要交付过就标成「交付」。
      const kind = entry.kind === 'present' || (prev && prev.kind === 'present') ? 'present' : entry.kind
      outputs.set(full, { path: full, name: baseName(full), kind, at: Math.max(at, prev ? prev.at : 0), count: (prev ? prev.count : 0) + 1 })
    }
  }
  return Array.from(outputs.values())
    .sort((a, b) => b.at - a.at)
    .slice(0, OUTPUT_LIMIT)
}

const OUTPUT_TOOLS = new Set(['write', 'edit', 'apply_patch', 'str_replace_editor', 'present'])

/** 读取并缓存一个存量会话里「已收口」的作业记录。 */
async function scanSessionJobs(persistence, snap) {
  const id = String(snap.header.id)
  const revision = String(snap.revision)
  const cached = historyCache.get(id)
  if (cached && cached.revision === revision) return cached.jobs
  const handle = await persistence.open(snap.header.id, 'read')
  try {
    const read = await handle.read()
    const events = read && Array.isArray(read.events) ? read.events : []
    const jobs = readJobsFromEvents(events)
      .filter((job) => job.status !== 'running')
      .map((job) =>
        Object.assign({}, job, {
          sessionId: id,
          cwdName: baseName(snap.header.cwd) || '未命名工作区',
          durationMs: job.finishedAt && job.startedAt ? Math.max(0, job.finishedAt - job.startedAt) : 0,
        }),
      )
    if (historyCache.size > 200) historyCache.clear()
    historyCache.set(id, { revision, jobs })
    return jobs
  } finally {
    if (handle && typeof handle.close === 'function') await handle.close()
  }
}

/** 跨会话的作业历史：最近 window 内已收口的作业，按结束时间倒序。 */
async function collectJobHistory(ctx, limit, windowMs) {
  const persistence = service(ctx, 'sessionPersistence')
  if (!persistence || typeof persistence.list !== 'function' || typeof persistence.open !== 'function') {
    return { ok: false, error: '会话持久化服务不可用' }
  }
  const snaps = await persistence.list()
  if (!Array.isArray(snaps)) return { ok: false, error: '会话列表不可用' }
  const policy = readPolicy()
  const want = Math.max(1, Math.min(HISTORY_LIMIT, Number(limit) || policy.historyLimit))
  const span = Number(windowMs) > 0 ? Number(windowMs) : policy.historyHours * 3600000
  const since = Date.now() - span
  const candidates = [...snaps]
    .sort((a, b) => (Number(b.header.createdAt) || 0) - (Number(a.header.createdAt) || 0))
    .slice(0, HISTORY_SCAN_SESSIONS)
  const rows = []
  const failed = []
  for (const snap of candidates) {
    try {
      const jobs = await scanSessionJobs(persistence, snap)
      for (const job of jobs) {
        if (job.finishedAt >= since) rows.push(job)
      }
    } catch (error) {
      failed.push(String(snap.header.id) + ': ' + String(error && error.message ? error.message : error))
    }
  }
  rows.sort((a, b) => b.finishedAt - a.finishedAt)
  const byStatus = { completed: 0, failed: 0, killed: 0, other: 0 }
  for (const row of rows) {
    if (row.status === 'completed') byStatus.completed += 1
    else if (row.status === 'failed') byStatus.failed += 1
    else if (row.status === 'killed') byStatus.killed += 1
    else byStatus.other += 1
  }
  return {
    ok: true,
    jobs: rows.slice(0, want),
    total: rows.length,
    byStatus,
    scanned: candidates.length,
    windowMs: span,
    failed: failed.slice(0, 3),
  }
}

/**
 * 账本成本（可选集成）。
 *
 * 隔离契约：
 *   - **只读** `~/.dsh/ledger/*.json`，不 import 账本、不加依赖、不要求任何服务；
 *   - 目录不存在 / 版本不符 / 解析失败 → 视为「没有这个能力」，成本节整段不出现；
 *   - 双模：快照带 `window` 就用窗口口径，否则用累计口径，**并把口径写进报告**。
 */
const LEDGER_DIR = join(process.env.DSH_HOME || join(homedir(), '.dsh-desktop'), '.dsh', 'ledger')
const LEDGER_MAX_FILES = 40
const LEDGER_STALE_MS = 10 * 60 * 1000

function readLedgerCosts(windowMs, now) {
  let entries = []
  try {
    entries = readdirSync(LEDGER_DIR).filter((name) => name.endsWith('.json'))
  } catch {
    return { available: false, reason: 'no-dir' }
  }
  if (entries.length === 0) return { available: false, reason: 'empty' }

  const files = []
  for (const name of entries.slice(0, LEDGER_MAX_FILES)) {
    const path = join(LEDGER_DIR, name)
    let stat = null
    let parsed = null
    try {
      stat = statSync(path)
      parsed = JSON.parse(readFileSync(path, 'utf8'))
    } catch {
      continue
    }
    if (!parsed || parsed.version !== 1) continue
    const totals = parsed.totals || {}
    const cost = totals.cost || {}
    if (typeof cost.amount !== 'number' || typeof cost.currency !== 'string') continue
    const lastAt = Date.parse(parsed.generatedAt || '')
    const lastAtMs = Number.isFinite(lastAt) ? lastAt : Number(stat.mtimeMs) || 0
    if (lastAtMs > 0 && now - lastAtMs > windowMs) continue // 窗口内没活跃过就不计入
    const windowed = parsed.window && typeof parsed.window === 'object' && typeof parsed.window.cost === 'number'
    files.push({
      sessionId: String(parsed.sessionId || name),
      currency: cost.currency,
      amountTotal: Number(cost.amount) || 0,
      amountWindow: windowed ? Number(parsed.window.cost) : null,
      saved: Number((totals.saved && totals.saved.amount) || 0),
      entriesTotal: Number(totals.entries) || 0,
      entriesWindow: windowed ? Number(parsed.window.entries) || 0 : null,
      unknownTotal: Number(cost.unknownEntries) || 0,
      unknownWindow: windowed ? Number(parsed.window.unknownEntries) || 0 : null,
      truncated: parsed.truncated === true,
      windowed,
      // 账本自己说「窗口可能不完整」（环淘汰过早期条目）时，必须一路带出去
      covered: windowed ? parsed.window.covered !== false : true,
      lastAt: lastAtMs,
    })
  }
  if (files.length === 0) return { available: false, reason: 'unusable' }

  const currencies = new Set(files.map((file) => file.currency))
  if (currencies.size > 1) return { available: false, reason: 'multi-currency' }

  // 口径要么全是窗口、要么全是累计：混算出来的数字没有意义。
  const windowedAll = files.every((file) => file.windowed)
  let amount = 0
  let saved = 0
  let calls = 0
  let unknown = 0
  let truncated = false
  let newest = 0
  let staleFiles = 0
  let incomplete = false
  for (const file of files) {
    amount += windowedAll ? Number(file.amountWindow) || 0 : file.amountTotal
    saved += file.saved
    calls += windowedAll ? Number(file.entriesWindow) || 0 : file.entriesTotal
    unknown += windowedAll ? Number(file.unknownWindow) || 0 : file.unknownTotal
    truncated = truncated || file.truncated
    newest = Math.max(newest, file.lastAt)
    if (now - file.lastAt > LEDGER_STALE_MS) staleFiles += 1
    if (file.windowed && file.covered === false) incomplete = true
  }

  return {
    available: true,
    currency: files[0].currency,
    amount: Math.round(amount * 1e6) / 1e6,
    saved: Math.round(saved * 1e6) / 1e6,
    calls,
    unknown,
    sessions: files.length,
    truncated,
    windowed: windowedAll,
    newestAt: newest,
    stale: staleFiles > 0,
    staleAll: staleFiles === files.length,
    incomplete,
  }
}

// #region 待答队列（谁在等你回答）
/**
 * 「agent 正卡在等你回答」是值守最该先报的一件事，但宿主没有"待答列表"的只读接口。
 * 于是从**会话事件流**里推：`tool/call`(name=ask_user_question) 建立，`tool/result` 同 callId 收口，
 * `turn/end` 兜底清掉，超过 TTL 自动过期。
 *
 * 事件形状取自账本采集层的生产代码（tool/call 带 name 与 callId），不是猜的。
 * 订阅挂在本插件（根 ctx）上；宿主对 agent 作用域有过滤，所以必须根级订阅。
 */
const PENDING_QUESTION_TTL = 30 * 60 * 1000
const pendingQuestions = new Map() // callId → { sessionId, at, summary }
const eventStream = { seen: 0, lastAt: 0, lastType: '' }

function questionTextOf(args) {
  let parsed = args
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return text(parsed, 160)
    }
  }
  if (!parsed || typeof parsed !== 'object') return ''
  const first = Array.isArray(parsed.questions) ? parsed.questions[0] : null
  const candidate =
    (first && (first.question || first.text || first.prompt || first.title || first.label || first.header)) ||
    parsed.question ||
    parsed.text ||
    parsed.prompt ||
    parsed.title
  return text(String(candidate || ''), 200)
}

/** 记一条会话事件。sessionId 用于把「待答」路由回对应航班。 */
function noteSessionEvent(sessionId, event) {
  const payload = event && event.data && typeof event.data === 'object' ? event.data : event
  const type = String((event && event.type) || (payload && payload.type) || '')
  const id = String(sessionId || '')
  if (type.length === 0) return
  eventStream.seen += 1
  eventStream.lastAt = Date.now()
  eventStream.lastType = type

  const callId = String((payload && payload.callId) || '')
  if (type === 'tool/call') {
    // 宿主真实事件的参数键是 `arguments`（JSON 字符串），测试/旧形态里有 `args` —— 两种都认。
    if (payload && payload.name === 'ask_user_question' && callId.length > 0 && id.length > 0) {
      const rawArgs = payload.args !== undefined ? payload.args : payload.arguments !== undefined ? payload.arguments : payload.input
      pendingQuestions.set(callId, { sessionId: id, at: Date.now(), summary: questionTextOf(rawArgs) })
    }
    return
  }
  if (type === 'tool/result' && callId.length > 0) {
    pendingQuestions.delete(callId)
    return
  }
  if (type === 'turn/end' && id.length > 0) {
    for (const [key, value] of pendingQuestions) {
      if (value.sessionId === id) pendingQuestions.delete(key)
    }
  }
}

/** 当前有效待答项（按时间倒序，过期即丢）。 */
function listPendingQuestions(now) {
  const at = Number(now) || Date.now()
  const rows = []
  for (const [callId, value] of pendingQuestions) {
    if (at - value.at > PENDING_QUESTION_TTL) {
      pendingQuestions.delete(callId)
      continue
    }
    rows.push({ callId, sessionId: value.sessionId, at: value.at, summary: value.summary })
  }
  rows.sort((a, b) => b.at - a.at)
  return rows
}

/** 插件自己的数据目录（策略、审计都放这里；不碰用户的代码工作区）。 */
const TOWER_DATA_DIR = join(process.env.DSH_HOME || join(homedir(), '.dsh-desktop'), '.dsh', 'tower')

// #region 策略（L3 治理：阈值可配置）
/**
 * 策略文件：$DSH_HOME/.dsh/tower/policy.json（可选，不存在即用默认值）。
 * 改完即生效（按 mtime 失效缓存），不需要重启。
 *
 * 默认值刻意保守：自动暂停 **默认关闭**，且要求目标处于 active 且长时间无提交事件。
 * 自动动作会记入处置历史与审计（verb = auto-pause），不做静默改动。
 */
const POLICY_FILE = join(TOWER_DATA_DIR, 'policy.json')

const DEFAULT_POLICY = {
  idleMinutes: 20,
  historyHours: 24,
  historyLimit: 20,
  notifyOnlyUrgent: true,
  includeCost: true,
  autoPauseEnabled: false,
  autoPauseAfterMinutes: 45,
}

let policyCache = { key: '', value: null }

function clampNumber(value, fallback, min, max) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function normalizePolicy(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const auto = source.autoPause && typeof source.autoPause === 'object' ? source.autoPause : {}
  return {
    idleMinutes: clampNumber(source.idleMinutes, DEFAULT_POLICY.idleMinutes, 1, 1440),
    historyHours: clampNumber(source.historyHours, DEFAULT_POLICY.historyHours, 1, 168),
    historyLimit: clampNumber(source.historyLimit, DEFAULT_POLICY.historyLimit, 1, 100),
    notifyOnlyUrgent: source.notifyOnlyUrgent !== false,
    includeCost: source.includeCost !== false,
    autoPauseEnabled: auto.enabled === true,
    autoPauseAfterMinutes: clampNumber(auto.afterIdleMinutes, DEFAULT_POLICY.autoPauseAfterMinutes, 5, 1440),
  }
}

/** 团队共享策略：由 `TOWER_POLICY` 指定绝对路径（可指向仓库里受版本控制的文件）。 */
const TEAM_POLICY_FILE = (() => {
  const raw = typeof process.env.TOWER_POLICY === 'string' ? process.env.TOWER_POLICY.trim() : ''
  if (raw.length === 0) return null
  try {
    return resolve(raw)
  } catch {
    return null
  }
})()

/** 读一份策略文件：{ value, mtimeMs, error }；文件不存在不算错误。 */
function readPolicyFile(file) {
  try {
    const stat = statSync(file)
    const value = JSON.parse(readFileSync(file, 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { value: null, mtimeMs: stat.mtimeMs, size: stat.size, error: '不是 JSON 对象' }
    }
    return { value, mtimeMs: stat.mtimeMs, size: stat.size, error: null }
  } catch (error) {
    if (error && error.code === 'ENOENT') return { value: null, mtimeMs: -1, error: null }
    return { value: null, mtimeMs: -1, error: text(error && error.message ? error.message : error, 120) }
  }
}

/** 一层深合并：团队策略只覆盖它显式写了的键，其余保留本机值。 */
function mergePolicyLayers(personal, team) {
  if (!personal) return team || null
  if (!team) return personal
  const merged = Object.assign({}, personal)
  for (const [key, value] of Object.entries(team)) {
    const mine = merged[key]
    const bothPlain =
      mine && typeof mine === 'object' && !Array.isArray(mine) && value && typeof value === 'object' && !Array.isArray(value)
    merged[key] = bothPlain ? Object.assign({}, mine, value) : value
  }
  return merged
}

/**
 * 生效策略 + 来源。
 *
 * 顺序是 **默认 ← 本机 ← 团队**：阈值类规则通常由团队统一（同一套「多久算空转」），
 * 个人只想改通知偏好——团队只覆盖它显式写了的键。
 */
function loadPolicy() {
  const personal = readPolicyFile(POLICY_FILE)
  const team = TEAM_POLICY_FILE ? readPolicyFile(TEAM_POLICY_FILE) : { value: null, mtimeMs: -1, error: null }
  // size 一起进键：同一毫秒内改写两次时 mtime 不变，只看 mtime 会读旧值
  const key =
    String(personal.mtimeMs) + ':' + String(personal.size) + ':' + String(team.mtimeMs) + ':' + String(team.size) + ':' + String(TEAM_POLICY_FILE)
  if (policyCache.key === key) return policyCache.value

  const sources = []
  const warnings = []
  if (personal.value || personal.error) {
    sources.push({ kind: 'personal', path: POLICY_FILE, mtimeMs: personal.mtimeMs, ok: personal.error === null })
  }
  if (personal.error) warnings.push('本机策略无法解析：' + personal.error)
  if (TEAM_POLICY_FILE) {
    sources.push({
      kind: 'team',
      path: TEAM_POLICY_FILE,
      mtimeMs: team.mtimeMs,
      ok: team.error === null && team.value !== null,
    })
    if (team.error) warnings.push('团队策略无法解析：' + team.error)
  }

  const merged = mergePolicyLayers(personal.value, team.value)
  const value = merged ? normalizePolicy(merged) : DEFAULT_POLICY
  const result = { policy: value, sources, warnings }
  policyCache = { key, value: result }
  return result
}

/** 只要生效策略（沿用既有调用点）。 */
function readPolicy() {
  return loadPolicy().policy
}

/** 测试用：丢掉缓存。 */
function resetPolicyCache() {
  policyCache = { key: '', value: null }
}
// #endregion

// #region 审计（L4 起点）
/**
 * 本地审计日志：**默认关闭**。开启后把「人点过且成功」的动作追加成 JSONL，
 * 每条带前一条的 hash（sha256），形成可校验的哈希链。
 *
 * 位置：$DSH_HOME/.dsh/tower/（与插件自身状态放一起，不写用户的代码工作区）
 * 关闭时一行都不写；开启是用户的显式动作，不是默认行为。
 */
const AUDIT_DIR = TOWER_DATA_DIR
const AUDIT_STATE_FILE = join(AUDIT_DIR, 'audit.json')
const AUDIT_LOG_FILE = join(AUDIT_DIR, 'audit.jsonl')

let auditHeadCache = null

function readAuditState() {
  try {
    const parsed = JSON.parse(readFileSync(AUDIT_STATE_FILE, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : { enabled: false }
  } catch {
    return { enabled: false }
  }
}

function writeAuditState(state) {
  try {
    mkdirSync(AUDIT_DIR, { recursive: true })
    writeFileSync(AUDIT_STATE_FILE, JSON.stringify(state), { mode: 0o600 })
    return true
  } catch {
    return false
  }
}

/** 本机操作者：单机单人时够用，团队里至少能分清是哪台机器。 */
const AUDIT_ACTOR = (() => {
  try {
    return { user: userInfo().username, host: hostname() }
  } catch {
    return { user: '', host: '' }
  }
})()

function actorOf(record) {
  const actor = record && record.actor
  if (!actor || typeof actor !== 'object') return ''
  return String(actor.user || '') + '@' + String(actor.host || '')
}

/**
 * 哈希口径带版本：v2 起把 actor 也纳入，v1 老记录按原口径校验。
 * 不这么做，要么老日志全部校验失败，要么「谁」可以随便改而链不报。
 */
function auditHash(prev, record) {
  const fields = [prev, record.seq, record.at, record.verb, record.sessionId, record.label, record.outcome]
  if (Number(record.v) >= 2) fields.push(actorOf(record))
  return createHash('sha256').update(fields.join('|')).digest('hex')
}

/** 审计单文件上限；超过就轮转到 .1（只留一份备份，避免无限增长）。 */
const AUDIT_MAX_BYTES = (() => {
  const raw = Number(process.env.TOWER_AUDIT_MAX_BYTES)
  return Number.isFinite(raw) && raw > 0 ? raw : 5 * 1024 * 1024
})()

/** 轮转：把当前日志挪成 .1 并重开一条链。链是「每文件一条」，不跨文件续接。 */
function rotateAuditIfNeeded() {
  try {
    const stat = statSync(AUDIT_LOG_FILE)
    if (stat.size < AUDIT_MAX_BYTES) return false
    renameSync(AUDIT_LOG_FILE, AUDIT_LOG_FILE + '.1')
    auditHeadCache = { seq: 0, hash: '' }
    return true
  } catch {
    return false
  }
}

function auditHead() {
  if (auditHeadCache !== null) return auditHeadCache
  let head = { seq: 0, hash: '' }
  try {
    const lines = readFileSync(AUDIT_LOG_FILE, 'utf8').split('\n').filter(Boolean)
    const last = lines[lines.length - 1]
    if (last) {
      const record = JSON.parse(last)
      head = { seq: Number(record.seq) || lines.length, hash: String(record.hash || '') }
    }
  } catch {
    /* 文件不存在即空链 */
  }
  auditHeadCache = head
  return head
}

/** 追加一条；未开启时什么都不做（连目录都不建）。 */
function appendAudit(entry) {
  if (!readAuditState().enabled) return
  const head = auditHead()
  rotateAuditIfNeeded()
  const rotatedHead = auditHead()
  const record = {
    v: 2,
    seq: rotatedHead.seq + 1,
    at: Number(entry.at) || Date.now(),
    verb: String(entry.verb || ''),
    sessionId: String(entry.sessionId || ''),
    label: String(entry.label || ''),
    outcome: String(entry.outcome || 'ok'),
    actor: AUDIT_ACTOR,
    prev: rotatedHead.hash,
  }
  record.hash = auditHash(record.prev, record)
  record.hash = auditHash(record.prev, record)
  try {
    mkdirSync(AUDIT_DIR, { recursive: true })
    appendFileSync(AUDIT_LOG_FILE, JSON.stringify(record) + '\n', { mode: 0o600 })
    auditHeadCache = { seq: record.seq, hash: record.hash }
  } catch {
    /* 写不下去就保持链头不变，下一次重试 */
  }
}

function auditStatus() {
  const state = readAuditState()
  let count = 0
  let head = { seq: 0, hash: '' }
  try {
    const lines = readFileSync(AUDIT_LOG_FILE, 'utf8').split('\n').filter(Boolean)
    count = lines.length
    if (lines.length > 0) {
      const last = JSON.parse(lines[lines.length - 1])
      head = { seq: Number(last.seq) || count, hash: String(last.hash || '') }
    }
  } catch {
    /* 没有日志就是 0 条 */
  }
  let bytes = 0
  try {
    bytes = statSync(AUDIT_LOG_FILE).size
  } catch {
    bytes = 0
  }
  return { enabled: Boolean(state.enabled), path: AUDIT_LOG_FILE, count, head, bytes, maxBytes: AUDIT_MAX_BYTES, actor: AUDIT_ACTOR }
}

function auditDownload() {
  try {
    return readFileSync(AUDIT_LOG_FILE, 'utf8')
  } catch {
    return ''
  }
}

/** 重算整条链：任何一条被改、被删、被调序都会在这里暴露。 */
function auditVerify() {
  let lines = []
  try {
    lines = readFileSync(AUDIT_LOG_FILE, 'utf8').split('\n').filter(Boolean)
  } catch {
    return { ok: true, count: 0, head: '' }
  }
  let prev = ''
  for (let index = 0; index < lines.length; index += 1) {
    let record = null
    try {
      record = JSON.parse(lines[index])
    } catch {
      return { ok: false, at: index + 1, reason: 'json' }
    }
    if (Number(record.seq) !== index + 1) return { ok: false, at: index + 1, reason: 'seq' }
    if (String(record.prev || '') !== prev) return { ok: false, at: index + 1, reason: 'prev' }
    if (auditHash(prev, record) !== record.hash) return { ok: false, at: index + 1, reason: 'hash' }
    prev = record.hash
  }
  return { ok: true, count: lines.length, head: prev }
}
// #endregion

// #region 值守报告（L3 治理：可交接的记录）
/** 只会被我们自己的报告用到，因此只支持报告里出现的语法，避免引一个 Markdown 库。 */
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function inlineHtml(textValue) {
  // 只处理 **加粗**，其余按纯文本转义
  const parts = String(textValue).split('**')
  return parts
    .map((part, index) => (index % 2 === 1 ? '<strong>' + escapeHtml(part) + '</strong>' : escapeHtml(part)))
    .join('')
}

function markdownToHtml(markdown) {
  const lines = String(markdown || '').split('\n')
  const out = []
  let inList = false
  const closeList = () => {
    if (inList) {
      out.push('</ul>')
      inList = false
    }
  }
  for (const line of lines) {
    if (line.startsWith('## ')) {
      closeList()
      out.push('<h2>' + inlineHtml(line.slice(3)) + '</h2>')
      continue
    }
    if (line.startsWith('# ')) {
      closeList()
      out.push('<h1>' + inlineHtml(line.slice(2)) + '</h1>')
      continue
    }
    if (line.trim() === '---') {
      closeList()
      out.push('<hr />')
      continue
    }
    if (line.startsWith('  - ')) {
      if (!inList) {
        out.push('<ul>')
        inList = true
      }
      out.push('<li class="sub">' + inlineHtml(line.slice(4)) + '</li>')
      continue
    }
    if (line.startsWith('- ')) {
      if (!inList) {
        out.push('<ul>')
        inList = true
      }
      out.push('<li>' + inlineHtml(line.slice(2)) + '</li>')
      continue
    }
    if (line.trim().length === 0) {
      closeList()
      continue
    }
    closeList()
    out.push('<p>' + inlineHtml(line) + '</p>')
  }
  closeList()
  return out.join('\n')
}

/** 独立 HTML：单文件、内联样式、无外部依赖，发给别人直接双击就能看。 */
function buildReportHtmlDocument(markdown, meta) {
  const body = markdownToHtml(markdown)
  return [
    '<!doctype html>',
    '<html lang="zh-CN"><head><meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    '<title>' + escapeHtml((meta.title || '值守报告') + ' · ' + meta.generatedAt) + '</title>',
    '<style>',
    ':root { color-scheme: light dark; }',
    '* { box-sizing: border-box; }',
    'body { margin: 0; padding: 32px 18px 56px; background: #f6f7f9; color: #1f2328;',
    '  font: 15px/1.7 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", sans-serif; }',
    '.sheet { max-width: 760px; margin: 0 auto; background: #fff; border: 1px solid #e6e8eb; border-radius: 14px;',
    '  padding: 28px 30px 24px; box-shadow: 0 1px 3px rgba(16,24,40,.06); }',
    'h1 { font-size: 20px; margin: 0 0 14px; letter-spacing: .01em; }',
    'h2 { font-size: 13px; text-transform: none; letter-spacing: .06em; color: #57606a; margin: 26px 0 8px;',
    '  padding-bottom: 6px; border-bottom: 1px solid #eef0f3; }',
    'ul { margin: 0 0 4px; padding-left: 20px; }',
    'li { margin: 3px 0; }',
    'li.sub { list-style: circle; color: #57606a; font-size: 13px; }',
    'p { margin: 6px 0; }',
    'strong { font-weight: 600; }',
    'hr { border: 0; border-top: 1px solid #eef0f3; margin: 24px 0 12px; }',
    '.meta { color: #8b949e; font-size: 12px; margin-top: 18px; }',
    '@media (prefers-color-scheme: dark) {',
    '  body { background: #0d1117; color: #e6edf3; }',
    '  .sheet { background: #161b22; border-color: #30363d; }',
    '  h2 { color: #8b949e; border-color: #21262d; }',
    '  li.sub, .meta { color: #8b949e; }',
    '  hr { border-color: #21262d; }',
    '}',
    '</style></head><body><div class="sheet">',
    body,
    '<div class="meta">由塔台 ' + escapeHtml(meta.version) + ' 生成 · 本机只读快照 · 不含对话内容</div>',
    '</div></body></html>',
  ].join('\n')
}
// #endregion

/** 报告是给人看的，不能漏出原始枚举。 */
const VERB_LABELS = { pause: '暂停', resume: '继续', complete: '完成', kill: '终止', run: '立即执行', 'auto-pause': '自动暂停', prompt: '发指令', create: '建目标' }
const JOB_LABELS = { completed: '已完成', killed: '已终止', failed: '失败', running: '运行中', stopping: '终止中' }
const PHASE_LABELS = { active: '执行中', paused: '已暂停', blocked: '受阻', complete: '已完成' }

function labelOf(table, raw) {
  const key = String(raw || '')
  return table[key] || key
}

/** 单行化：Markdown 列表项里不能出现换行。 */
function oneLine(value, limit) {
  return text(String(value || '').replace(/\s+/g, ' ').trim(), limit || 160)
}

function clockOf(ms) {
  const date = new Date(Number(ms) || Date.now())
  const pad = (value) => (value < 10 ? '0' + value : String(value))
  return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
}

function dayOf(ms) {
  const date = new Date(Number(ms) || Date.now())
  const pad = (value) => (value < 10 ? '0' + value : String(value))
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
}

/**
 * 近 N 日（含今天）的作业收口趋势：按本地日期分桶，统计完成 / 失败 / 终止。
 * 只读会话记录，不新增任何落盘文件；扫描范围与「作业历史」相同（最近 HISTORY_SCAN_SESSIONS 个会话），
 * 所以它是「这段时间的活跃度」的保守下界，而不是全量账本。
 */
async function collectDailyActivity(ctx, now, days) {
  const span = Math.max(1, Math.min(31, Number(days) || 7))
  const persistence = service(ctx, 'sessionPersistence')
  if (!persistence || typeof persistence.list !== 'function' || typeof persistence.open !== 'function') {
    return { ok: false, error: '会话持久化服务不可用', days: [], total: 0, scanned: 0, readable: 0 }
  }
  const snaps = await persistence.list()
  if (!Array.isArray(snaps)) return { ok: false, error: '会话列表不可用', days: [], total: 0, scanned: 0, readable: 0 }
  const order = []
  const buckets = new Map()
  for (let i = span - 1; i >= 0; i -= 1) {
    const key = dayOf(now - i * 86400000)
    order.push(key)
    buckets.set(key, { date: key, completed: 0, failed: 0, killed: 0, other: 0, total: 0 })
  }
  const earliest = new Date(now - (span - 1) * 86400000)
  earliest.setHours(0, 0, 0, 0)
  const since = earliest.getTime()
  const candidates = [...snaps]
    .sort((a, b) => (Number(b.header.createdAt) || 0) - (Number(a.header.createdAt) || 0))
    .slice(0, HISTORY_SCAN_SESSIONS)
  let scanned = 0
  let readable = 0
  for (const snap of candidates) {
    scanned += 1
    try {
      const jobs = await scanSessionJobs(persistence, snap)
      readable += 1
      for (const job of jobs) {
        if (!job.finishedAt || job.finishedAt < since || job.finishedAt > now + 60000) continue
        const bucket = buckets.get(dayOf(job.finishedAt))
        if (!bucket) continue
        bucket.total += 1
        if (job.status === 'completed') bucket.completed += 1
        else if (job.status === 'failed') bucket.failed += 1
        else if (job.status === 'killed') bucket.killed += 1
        else bucket.other += 1
      }
    } catch {
      /* 单个会话读不到就跳过，并在结论里如实标注 */
    }
  }
  const rows = order.map((key) => buckets.get(key))
  const total = rows.reduce((sum, row) => sum + row.total, 0)
  return { ok: true, days: rows, total, scanned, readable }
}

/**
 * 本周小结用的原始数据：最近 7 天内已收口的后台作业（跨会话只读）。
 * 与逐日趋势同一口径（扫描最近 WEEK_SCAN_SESSIONS 个会话、按持久化 revision 缓存），
 * 所以它是「这段时间活跃度」的保守下界，而不是全量账本。
 */
async function collectWeekJobs(ctx, now) {
  const persistence = service(ctx, 'sessionPersistence')
  if (!persistence || typeof persistence.list !== 'function' || typeof persistence.open !== 'function') {
    return { ok: false, error: '会话持久化服务不可用', jobs: [], scanned: 0, readable: 0 }
  }
  const snaps = await persistence.list()
  if (!Array.isArray(snaps)) return { ok: false, error: '会话列表不可用', jobs: [], scanned: 0, readable: 0 }
  const since = now - WEEK_SPAN_MS
  const candidates = [...snaps]
    .sort((a, b) => (Number(b.header.createdAt) || 0) - (Number(a.header.createdAt) || 0))
    .slice(0, WEEK_SCAN_SESSIONS)
  let scanned = 0
  let readable = 0
  const jobs = []
  for (const snap of candidates) {
    scanned += 1
    try {
      const found = await scanSessionJobs(persistence, snap)
      readable += 1
      for (const job of found) {
        if (!job.finishedAt || job.finishedAt < since || job.finishedAt > now + 60000) continue
        jobs.push(job)
      }
    } catch {
      /* 单个会话读不到就跳过，结论里如实标注 scanned/readable */
    }
  }
  jobs.sort((a, b) => b.finishedAt - a.finishedAt)
  return { ok: true, jobs, scanned, readable }
}

/** 读本周审计记录（如果审计日志存在）；坏行跳过，不因为一行坏了整份周报失败。 */
function readAuditWindow(since) {
  let lines = []
  try {
    lines = readFileSync(AUDIT_LOG_FILE, 'utf8').split('\n').filter(Boolean)
  } catch {
    return []
  }
  const entries = []
  for (const line of lines) {
    try {
      const record = JSON.parse(line)
      if (Number(record.at) >= since && record.at <= Date.now() + 60000) entries.push(record)
    } catch {
      /* 坏行跳过 */
    }
  }
  return entries
}

/** 时长给人看：秒 / 分秒 / 小时分。报告专用。 */
function formatSpan(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000))
  if (total < 60) return total + ' 秒'
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return minutes + ' 分 ' + (total % 60) + ' 秒'
  return Math.floor(minutes / 60) + ' 小时 ' + (minutes % 60) + ' 分'
}

const HUMAN_ACTION_VERBS = ['resume', 'prompt', 'run', 'complete', 'pause', 'kill']

/**
 * 「本周放行 / 卡最久」小结：纯本地、最近 7 天。
 * - 放行：后台作业正常收口（completed）+ 你点过的人工处置（审计里 resume/prompt/run/complete/pause/kill）
 * - 卡最久：本周耗时最长的 3 条已收口作业
 * - 失败热点：按作业名聚合的失败次数 Top 3
 * 不读对话内容、不写盘（除非审计本来就在记）。
 */
async function buildWeeklyReport(ctx, nowArg) {
  const now = Number(nowArg) || Date.now()
  const week = await collectWeekJobs(ctx, now)
  const jobs = week.jobs
  const totals = { completed: 0, failed: 0, killed: 0, other: 0, total: jobs.length }
  for (const job of jobs) {
    if (job.status === 'completed') totals.completed += 1
    else if (job.status === 'failed') totals.failed += 1
    else if (job.status === 'killed') totals.killed += 1
    else totals.other += 1
  }
  const slowest = jobs
    .filter((job) => Number(job.durationMs) > 0)
    .sort((a, b) => Number(b.durationMs) - Number(a.durationMs))
    .slice(0, 3)
  const failureMap = new Map()
  for (const job of jobs) {
    if (job.status !== 'failed') continue
    const key = String(job.label || '（未命名作业）')
    const prev = failureMap.get(key)
    if (!prev) failureMap.set(key, { label: key, count: 1, lastAt: job.finishedAt || 0, cwdName: job.cwdName || '', detail: job.detail || '' })
    else {
      prev.count += 1
      if ((job.finishedAt || 0) > prev.lastAt) {
        prev.lastAt = job.finishedAt || 0
        prev.cwdName = job.cwdName || prev.cwdName
        prev.detail = job.detail || prev.detail
      }
    }
  }
  const failures = Array.from(failureMap.values()).sort((a, b) => b.count - a.count || b.lastAt - a.lastAt).slice(0, 3)
  const auditEntries = readAuditWindow(now - WEEK_SPAN_MS)
  const human = {}
  for (const verb of HUMAN_ACTION_VERBS) human[verb] = 0
  for (const entry of auditEntries) {
    if (entry.verb in human) human[entry.verb] += 1
  }
  const humanTotal = HUMAN_ACTION_VERBS.reduce((sum, verb) => sum + human[verb], 0)
  const humanRelease = human.resume + human.prompt + human.run + human.complete

  const days = []
  const bucketByDay = new Map()
  for (let i = 6; i >= 0; i -= 1) {
    const key = dayOf(now - i * 86400000)
    const bucket = { date: key, completed: 0, failed: 0, killed: 0, other: 0, total: 0 }
    days.push(bucket)
    bucketByDay.set(key, bucket)
  }
  for (const job of jobs) {
    const bucket = bucketByDay.get(dayOf(job.finishedAt))
    if (!bucket) continue
    bucket.total += 1
    if (job.status === 'completed') bucket.completed += 1
    else if (job.status === 'failed') bucket.failed += 1
    else if (job.status === 'killed') bucket.killed += 1
    else bucket.other += 1
  }

  const lines = []
  lines.push('# 本周小结 · ' + dayOf(now - 6 * 86400000).slice(5) + ' ~ ' + dayOf(now).slice(5))
  lines.push('')
  lines.push('- 范围：最近 7 天（' + dayOf(now - 6 * 86400000) + ' 至 ' + dayOf(now) + '，本地时间）')
  lines.push('- 塔台版本：' + PLUGIN_VERSION)
  lines.push('')

  lines.push('## 一、本周放行')
  if (!week.ok) {
    lines.push('')
    lines.push('- 无（' + oneLine(week.error, 80) + '）')
  } else if (totals.total === 0) {
    lines.push('')
    lines.push('- 本周没有已收口的后台作业（扫描了 ' + week.scanned + ' 个会话）')
  } else {
    lines.push('')
    lines.push(
      '- 后台作业：完成（放行）' + totals.completed + ' · 失败 ' + totals.failed + ' · 终止 ' + totals.killed + ' · 合计 ' + totals.total,
    )
  }
  if (humanTotal === 0) {
    lines.push('- 人工处置（本机审计）：无记录（审计默认关闭，开启后才统计你点过的继续 / 发指令 / 暂停 / 终止）')
  } else {
    lines.push(
      '- 人工处置（本机审计）：放行 ' +
        humanRelease +
        ' 次（继续 ' +
        human.resume +
        ' · 发指令 ' +
        human.prompt +
        ' · 立即执行 ' +
        human.run +
        ' · 完成 ' +
        human.complete +
        '）· 暂停 ' +
        human.pause +
        ' · 终止 ' +
        human.kill,
    )
  }
  lines.push('')

  lines.push('## 二、卡最久（本周耗时最长的 3 条）')
  if (slowest.length === 0) {
    lines.push('')
    lines.push('- 本周没有可计算耗时的已收口作业')
  } else {
    lines.push('')
    slowest.forEach((job, index) => {
      lines.push(
        '- ' +
          (index + 1) +
          '. ' +
          formatSpan(job.durationMs) +
          ' · ' +
          oneLine(job.label || job.id, 80) +
          ' · ' +
          labelOf(JOB_LABELS, job.status) +
          ' · ' +
          oneLine(job.cwdName || '未命名工作区', 30),
      )
    })
  }
  lines.push('')

  lines.push('## 三、失败热点（按作业名）')
  if (failures.length === 0) {
    lines.push('')
    lines.push('- 本周没有失败的后台作业')
  } else {
    lines.push('')
    for (const row of failures) {
      lines.push(
        '- ' +
          oneLine(row.label, 80) +
          ' × ' +
          row.count +
          ' · 最近 ' +
          dayOf(row.lastAt).slice(5) +
          ' ' +
          clockOf(row.lastAt).slice(0, 5) +
          ' · ' +
          oneLine(row.cwdName || '未命名工作区', 30) +
          (row.detail ? ' · ' + oneLine(row.detail, 60) : ''),
      )
    }
  }
  lines.push('')

  lines.push('## 四、每日趋势（作业收口）')
  if (!week.ok) {
    lines.push('')
    lines.push('- 无（' + oneLine(week.error, 80) + '）')
  } else if (totals.total === 0) {
    lines.push('')
    lines.push('- 最近 7 天没有已收口的后台作业（扫描了 ' + week.scanned + ' 个会话）')
  } else {
    lines.push('')
    const peak = Math.max(1, ...days.map((row) => row.total))
    for (const row of days) {
      const bar = row.total === 0 ? '·' : '▇'.repeat(Math.max(1, Math.round((row.total / peak) * 12)))
      lines.push('- ' + row.date.slice(5) + '  ' + bar + ' ' + row.total + (row.failed > 0 ? '（失败 ' + row.failed + '）' : ''))
    }
    lines.push('- 合计 ' + totals.total + ' 条：完成 ' + totals.completed + ' · 失败 ' + totals.failed + ' · 终止 ' + totals.killed)
  }
  lines.push('')

  lines.push('## 五、口径')
  lines.push('')
  lines.push(
    '- 只读最近 ' +
      (week.ok ? week.scanned : 0) +
      ' 个会话里能读到的作业记录' +
      (week.ok && week.readable < week.scanned ? '（其中 ' + (week.scanned - week.readable) + ' 个读取失败）' : '') +
      '，是保守下界，不是全量账本；不读对话内容、不写盘。',
  )
  lines.push('- 人工处置来自本机审计日志（默认关闭）；作业耗时 = 作业收口时间 − 启动时间。')
  lines.push('')

  return {
    ok: true,
    generatedAt: now,
    version: PLUGIN_VERSION,
    markdown: lines.join('\n'),
    totals,
    days,
    slowest: slowest.map((job) => ({
      id: job.id,
      label: job.label,
      status: job.status,
      durationMs: job.durationMs,
      cwdName: job.cwdName,
    })),
    failures,
    human: { total: humanTotal, release: humanRelease, ...human },
    scanned: week.ok ? week.scanned : 0,
    readable: week.ok ? week.readable : 0,
  }
}

/**
 * 把「现在 + 最近 N 小时」压成一份可交接的 Markdown。
 * 纯读：不改任何状态，不写盘（除非审计本身已开启）。缺服务时对应小节写「无」，不报错。
 */
async function buildShiftReport(ctx, hours) {
  const spanHours = Math.max(1, Math.min(168, Number(hours) || 24))
  const now = Date.now()
  const snapshot = await buildSnapshot(ctx, { lean: false })
  const history = await collectJobHistory(ctx, 20, spanHours * 3600000)
  const trend = await collectDailyActivity(ctx, now, 7)
  const closed = await collectClosedGoals(ctx, 8)
  const audit = auditStatus()
  const verify = audit.enabled ? auditVerify() : null

  const lines = []
  lines.push('# 值守报告 · ' + dayOf(now) + ' ' + clockOf(now))
  lines.push('')
  const effectiveInfo = loadPolicy()
  const effective = effectiveInfo.policy
  // 让读报告的人知道这套规则是谁定的：本机、团队，还是两者叠加。
  const policySourceNote =
    effectiveInfo.sources.length === 0
      ? ' · 来源：内置默认'
      : ' · 来源：' +
        effectiveInfo.sources
          .map((source) => (source.kind === 'team' ? '团队共享' : '本机') + (source.ok ? '' : '（解析失败，已忽略）'))
          .join(' + ')
  lines.push('- 范围：最近 ' + spanHours + ' 小时')
  lines.push(
    '- 策略：闲置 ' + effective.idleMinutes + ' 分钟判空转 · 自动暂停' + (effective.autoPauseEnabled ? '开启（超 ' + effective.autoPauseAfterMinutes + ' 分钟）' : '关闭') + policySourceNote,
  )
  lines.push('- 塔台版本：' + PLUGIN_VERSION)
  lines.push(
    '- 在飞 ' +
      snapshot.counts.live +
      ' · 执行中 ' +
      snapshot.counts.running +
      ' · 待处置 ' +
      (snapshot.counts.urgent + snapshot.counts.waiting) +
      ' · 后台 ' +
      snapshot.counts.jobs +
      ' · 定时 ' +
      snapshot.counts.schedules,
  )
  lines.push('')

  lines.push('## 一、待处置（需要人）')
  if (snapshot.attention.length === 0) {
    lines.push('')
    lines.push('- 无')
  } else {
    lines.push('')
    for (const item of snapshot.attention.slice(0, 10)) {
      const level = item.level === 'urgent' ? '紧急' : '等待'
      lines.push(
        '- [' + level + '] ' + oneLine(item.label, 40) + '：' + oneLine(item.title, 120) + '（' + clockOf(item.at) + '）',
      )
      if (item.detail) lines.push('  - ' + oneLine(item.detail, 160))
    }
  }
  lines.push('')

  lines.push('## 二、静默排行（谁最久没动静）')
  const silentRows = (snapshot.flights || [])
    .filter((flight) => flight.lastEventAt > 0)
    .map((flight) => ({ flight, silentMs: now - flight.lastEventAt }))
    .sort((a, b) => b.silentMs - a.silentMs)
    .slice(0, 5)
  if (silentRows.length === 0) {
    lines.push('')
    lines.push('- 无（没有可计算事件时间的活会话）')
  } else {
    lines.push('')
    for (const row of silentRows) {
      const flight = row.flight
      const state = flight.running
        ? '执行中'
        : flight.goal
          ? labelOf(PHASE_LABELS, flight.goal.phase)
          : '无目标'
      const what = flight.goal ? oneLine(flight.goal.objective, 80) : '（自由航行）'
      lines.push(
        '- ' +
          oneLine(flight.cwdName, 36) +
          ' · ' +
          state +
          ' · 静默 ' +
          Math.max(0, Math.round(row.silentMs / 60000)) +
          ' 分钟 · ' +
          what,
      )
    }
  }
  lines.push('')

  lines.push('## 三、本次处置（人点过且成功）')
  const recent = snapshot.recent || []
  if (recent.length === 0) {
    lines.push('')
    lines.push('- 无')
  } else {
    lines.push('')
    for (const entry of recent.slice(0, 15)) {
      lines.push(
        '- ' + clockOf(entry.at) + ' ' + labelOf(VERB_LABELS, entry.verb) + ' · ' + oneLine(entry.label, 100) + '（' + oneLine(entry.outcome, 20) + '）',
      )
    }
  }
  lines.push('')

  lines.push('## 四、近 7 日趋势（后台作业收口）')
  if (!trend.ok) {
    lines.push('')
    lines.push('- 无（' + oneLine(trend.error, 80) + '）')
  } else if (trend.total === 0) {
    lines.push('')
    lines.push('- 最近 7 天没有已收口的后台作业（扫描了 ' + trend.scanned + ' 个会话）')
  } else {
    lines.push('')
    const peak = Math.max(1, ...trend.days.map((row) => row.total))
    const sum = { completed: 0, failed: 0, killed: 0 }
    for (const row of trend.days) {
      sum.completed += row.completed
      sum.failed += row.failed
      sum.killed += row.killed
      const bar = row.total === 0 ? '·' : '▇'.repeat(Math.max(1, Math.round((row.total / peak) * 12)))
      lines.push('- ' + row.date.slice(5) + '  ' + bar + ' ' + row.total + (row.failed > 0 ? '（失败 ' + row.failed + '）' : ''))
    }
    lines.push(
      '- 合计 ' +
        trend.total +
        ' 条：完成 ' +
        sum.completed +
        ' · 失败 ' +
        sum.failed +
        ' · 终止 ' +
        sum.killed +
        ' · 单日峰值 ' +
        peak +
        (trend.readable < trend.scanned ? ' · ' + (trend.scanned - trend.readable) + ' 个会话读取失败' : ''),
    )
    lines.push('- 口径：按本地日期分桶 · 只统计会话记录里能读到的最近 ' + trend.scanned + ' 个会话 · 不写盘')
  }
  lines.push('')

  const ledger = readLedgerCosts(spanHours * 3600000, now)
  if (ledger.available && readPolicy().includeCost !== false) {
    lines.push('## 成本（来自账本）')
    lines.push('')
    const basis = ledger.windowed
      ? '窗口内增量（账本自带 window 字段）'
      : '这些会话自开始以来的累计（账本未提供窗口增量，口径偏大）'
    const stale = ledger.stale ? (ledger.staleAll ? ' · **数据可能已过期**' : ' · **部分会话数据可能已过期**') : ''
    lines.push(
      '- 合计 ' +
        (ledger.currency === 'CNY' ? '¥' : ledger.currency + ' ') +
        ledger.amount.toFixed(4) +
        ' / ' +
        ledger.calls +
        ' 次调用 · 缓存已省 ' +
        (ledger.currency === 'CNY' ? '¥' : ledger.currency + ' ') +
        ledger.saved.toFixed(2),
    )
    lines.push('- 口径：' + basis + ' · 按本地费率估算' + (ledger.unknown > 0 ? ' · 其中 ' + ledger.unknown + ' 条费率未知' : ''))
    lines.push('- 涉及会话 ' + ledger.sessions + ' 个 · 数据时间 ' + clockOf(ledger.newestAt) + stale)
    if (ledger.truncated) lines.push('- 注意：至少一个账本快照被截断（truncated），合计可能偏低')
    if (ledger.incomplete) lines.push('- 注意：部分会话的窗口可能不完整（账本环已淘汰早期条目），窗口合计可能偏低')
    lines.push('')
  }

  lines.push('## 五、产出（最近写入 / 交付的文件）')
  const outputRows = []
  for (const flight of snapshot.flights || []) {
    for (const out of flight.outputs || []) outputRows.push({ flight, out })
  }
  outputRows.sort((a, b) => b.out.at - a.out.at)
  if (outputRows.length === 0) {
    lines.push('')
    lines.push('- 无（只统计 write / edit / apply_patch / 交付 调用；bash 重定向不算）')
  } else {
    lines.push('')
    for (const row of outputRows.slice(0, 10)) {
      lines.push(
        '- ' +
          clockOf(row.out.at) +
          ' ' +
          oneLine(row.out.name, 60) +
          ' · ' +
          labelOf(OUTPUT_KIND_LABELS, row.out.kind) +
          ' · ' +
          oneLine(row.flight.cwdName, 24) +
          (row.out.count > 1 ? ' · 共 ' + row.out.count + ' 次' : ''),
      )
      lines.push('  - ' + oneLine(row.out.path, 160))
    }
  }
  lines.push('')

  lines.push('## 六、后台作业（最近 ' + spanHours + ' 小时，已收口）')
  if (!history.ok || history.jobs.length === 0) {
    lines.push('')
    lines.push('- 无' + (history.ok ? '' : '（' + oneLine(history.error, 80) + '）'))
  } else {
    const by = history.byStatus || { completed: 0, failed: 0, killed: 0, other: 0 }
    lines.push('')
    // 一页交接要的是结论，不是日志墙：先汇总，再只把失败摊开，最后附少量最近项。
    lines.push(
      '- 共 ' +
        history.total +
        ' 条：已完成 ' +
        by.completed +
        ' · 失败 ' +
        by.failed +
        ' · 终止 ' +
        by.killed +
        (by.other > 0 ? ' · 其它 ' + by.other : ''),
    )
    const failures = history.jobs.filter((job) => job.status === 'failed').slice(0, 5)
    const pick = failures.length > 0 ? failures : history.jobs.slice(0, 5)
    lines.push('')
    lines.push(failures.length > 0 ? '失败明细（最多 5 条）：' : '最近 5 条：')
    for (const job of pick) {
      const seconds = Math.round((job.durationMs || 0) / 1000)
      lines.push(
        '- ' +
          clockOf(job.finishedAt) +
          ' ' +
          oneLine(job.label, 56) +
          ' · ' +
          seconds +
          's' +
          (job.detail ? ' · ' + oneLine(job.detail, 40) : '') +
          '（' + oneLine(job.cwdName, 24) + '）',
      )
    }
    if (history.total > pick.length) {
      lines.push('- ……其余 ' + (history.total - pick.length) + ' 条已省略（面板可查完整历史）')
    }
  }
  lines.push('')

  lines.push('## 七、已收场会话（带目标的）')
  if (!closed.ok || closed.closed.length === 0) {
    lines.push('')
    lines.push('- 无' + (closed.ok ? '' : '（' + oneLine(closed.error, 80) + '）'))
  } else {
    lines.push('')
    for (const row of closed.closed) {
      const goal = row.goal || {}
      lines.push(
        '- ' + oneLine(row.cwdName, 40) + ' · ' + labelOf(PHASE_LABELS, goal.phase) + ' · ' + oneLine(goal.objective, 100) + ' · 第 ' + (goal.roundsStarted || 0) + '/' + (goal.maxGoalRounds || '∞') + ' 轮',
      )
    }
  }
  lines.push('')

  lines.push('## 八、审计')
  lines.push('')
  if (!audit.enabled) {
    lines.push('- 未开启（本地审计默认关闭）')
  } else {
    lines.push('- 记录中 · ' + audit.count + ' 条')
    lines.push('- 哈希链：' + (verify && verify.ok ? '完整（head ' + String(verify.head).slice(0, 12) + '…）' : '校验失败（第 ' + (verify && verify.at) + ' 条：' + (verify && verify.reason) + '）'))
    lines.push('- 路径：' + audit.path)
  }
  lines.push('')
  lines.push('---')
  lines.push('由塔台生成 · 本机只读快照 · 不含对话内容')

  return {
    ok: true,
    markdown: lines.join('\n'),
    generatedAt: now,
    windowHours: spanHours,
    version: PLUGIN_VERSION,
    counts: snapshot.counts,
  }
}
// #endregion

/** 某个可选服务是否具备全部所需方法（用来区分「本来就没有」和「有了但变了」）。 */
function hasMethods(ctx, name, methods) {
  const svc = service(ctx, name)
  if (!svc) return false
  return methods.every((method) => typeof svc[method] === 'function')
}

/**
 * 能力自检：面板哪些区块有数据源。
 * 缺失时面板会「静默降级成空区块」，用户很容易误判成「没有东西在跑」——
 * 所以要把这个事实显式暴露出来，也方便 G1 阶段收到的 issue 自带诊断。
 */
function collectCapabilities(ctx) {
  return {
    agents: hasMethods(ctx, 'agents', ['list']),
    goals: hasMethods(ctx, 'goals', ['get', 'pause', 'resume', 'complete']),
    goalCreate: hasMethods(ctx, 'goals', ['create']),
    jobs: hasMethods(ctx, 'jobs', ['list', 'kill']),
    log: hasMethods(ctx, 'jobs', ['get', 'readAt']),
    schedule: hasMethods(ctx, 'schedule', ['catalog']),
    sessions: hasMethods(ctx, 'sessions', ['get']),
    history: hasMethods(ctx, 'sessionPersistence', ['list', 'open']),
    // 从塔台向会话发一条指令（「接手」）：走宿主公开的 sessionController.prompt，不直接碰 agent 内部对象
    prompt: hasMethods(ctx, 'sessionController', ['prompt']),
  }
}

/** 把任何一次宿主调用收敛成值或兜底值；值守面板绝不因为一条脏数据整体失败。 */
function attempt(fn, fallback) {
  try {
    const value = fn()
    return value === undefined ? fallback : value
  } catch {
    return fallback
  }
}

async function attemptAsync(fn, fallback) {
  try {
    const value = await fn()
    return value === undefined ? fallback : value
  } catch {
    return fallback
  }
}

function text(value, limit) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length > limit ? trimmed.slice(0, limit) + '…' : trimmed
}

function shortId(value) {
  const bare = String(value ?? '').replace(/^session-/, '')
  return bare.length > 10 ? bare.slice(0, 10) : bare
}

function baseName(path) {
  if (typeof path !== 'string' || path.length === 0) return ''
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : path
}

function projectGoal(view) {
  if (!view || typeof view !== 'object') return null
  return {
    id: String(view.id ?? ''),
    revision: Number(view.revision) || 0,
    objective: text(view.objective, 400),
    phase: String(view.phase ?? 'active'),
    roundsStarted: Number(view.roundsStarted) || 0,
    maxGoalRounds: Number(view.maxGoalRounds) || 0,
    activation: String(view.activation ?? 'disarmed'),
    blockedCode: view.blockedReason ? String(view.blockedReason.code ?? '') : '',
    blockedMessage: view.blockedReason ? text(view.blockedReason.message, 240) : '',
    updatedAt: Number(view.updatedAt) || 0,
  }
}

/** 从作业 detail 里取退出码（宿主的写法是 "exit code: 3"）。 */
function exitCodeOfDetail(detail) {
  const m = /exit code:\s*(-?\d+)/i.exec(String(detail || ''))
  return m ? Number(m[1]) : null
}

/**
 * 后台作业算不算「失败」：宿主报 failed，或者命令跑完了但退出码非 0。
 * 宿主的 bash 后台作业只要跑完就记 completed，非 0 退出只写在 detail 里（"exit code: 3"），
 * 所以只认 status==='failed' 会把最常见的「后台命令跑挂了」全部漏掉（0.12.15 真机实测）。
 */
function isJobFailure(job) {
  if (!job) return false
  if (job.status === 'failed') return true
  if (job.status === 'completed') {
    const code = exitCodeOfDetail(job.detail)
    return code !== null && code !== 0
  }
  return false
}

function projectJob(job) {
  if (!job || typeof job !== 'object') return null
  const id = String(job.id ?? '')
  if (id.length === 0) return null
  const status = String(job.status ?? 'unknown')
  const detail = text(job.detail, 200)
  return {
    id,
    label: text(job.label, 160) || '未命名作业',
    kind: String(job.kind ?? ''),
    status: status === 'completed' && isJobFailure({ status, detail }) ? 'failed' : status,
    progress: text(job.progress, 200),
    detail,
    exitCode: exitCodeOfDetail(detail),
    startedAt: Number(job.startedAt) || 0,
    finishedAt: Number(job.finishedAt) || 0,
    outputBytes: Number(job.output && job.output.total) || 0,
  }
}

/**
 * 一个「航班」= 一个仍然活着的 agent。goal / 后台作业都挂在它下面。
 * 子代理也是独立会话，单独成行并标注 parent，方便看出是谁派出去的。
 */
function collectFlights(ctx, now) {
  const agentsSvc = service(ctx, 'agents')
  const goalsSvc = service(ctx, 'goals')
  const jobsSvc = service(ctx, 'jobs')
  const sessionsSvc = service(ctx, 'sessions')

  const live = attempt(() => (typeof agentsSvc?.list === 'function' ? agentsSvc.list() : []), []) || []
  const flights = []

  for (const agent of live) {
    const sessionId = String(agent?.id ?? '')
    if (sessionId.length === 0) continue

    const session = attempt(() => sessionsSvc?.get?.(agent.id), null) || null
    const header = (session && session.header) || attempt(() => agent?.session?.header, null) || null
    const boundary = session
      ? attempt(() => (typeof agentsSvc?.turnBoundaryOf === 'function' ? agentsSvc.turnBoundaryOf(session) : null), null)
      : null

    const goal = projectGoal(attempt(() => (typeof goalsSvc?.get === 'function' ? goalsSvc.get(agent) : null), null))

    const rawJobs = attempt(() => (typeof jobsSvc?.list === 'function' ? jobsSvc.list(agent.id) : []), []) || []
    const jobs = rawJobs
      .map(projectJob)
      .filter(Boolean)
      // 只保留活得下去的作业：正在跑的，或十分钟内刚结束的（失败要能看见）。
      .filter((job) => {
        if (job.status === 'running' || job.status === 'stopping') return true
        if (job.status === 'failed') return now - (job.finishedAt || job.startedAt) < 10 * 60 * 1000
        return false
      })
      .sort((a, b) => {
        const rank = (job) => (job.status === 'running' ? 0 : job.status === 'stopping' ? 1 : 2)
        return rank(a) - rank(b) || a.startedAt - b.startedAt
      })

    const cwd = header && typeof header.cwd === 'string' ? header.cwd : ''
    const running = Boolean(boundary && boundary.openTurnStartSeq !== null && boundary.openTurnStartSeq !== undefined)

    // 最后一次提交事件的时间：由 turnBoundary 指向的 seq 反查，比 goal.updatedAt 更贴近「有没有动静」。
    let lastEventAt = 0
    if (session && boundary && boundary.lastStepBoundary && boundary.lastStepBoundary.seq !== undefined) {
      const event = attempt(() => session.eventAt(boundary.lastStepBoundary.seq), null)
      lastEventAt = Number(event && event.time) || 0
    }
    if (lastEventAt === 0 && goal) lastEventAt = goal.updatedAt || 0

    // 产出：只看最近 OUTPUT_SCAN_EVENTS 条事件；拿不到事件就空数组，不影响其它字段。
    let outputs = []
    if (session && typeof session.snapshotEvents === 'function') {
      const total = Number(session.seq) || 0
      const from = Math.max(0, total - OUTPUT_SCAN_EVENTS)
      const events = attempt(() => session.snapshotEvents(from), null)
      outputs = readOutputsFromEvents(Array.isArray(events) ? events.slice(-OUTPUT_SCAN_EVENTS) : [], cwd)
    }

    flights.push({
      sessionId,
      short: shortId(sessionId),
      cwd,
      cwdName: baseName(cwd) || '未命名工作区',
      agentPreset: header && header.agentPreset ? String(header.agentPreset) : '',
      origin: header && header.origin === 'subagent' ? 'subagent' : 'root',
      parentSession: header && header.parentSession ? String(header.parentSession) : '',
      createdAt: header ? Number(header.createdAt) || 0 : 0,
      turn: boundary ? Number(boundary.lastTurn) || 0 : 0,
      running,
      lastEventAt,
      goal,
      jobs,
      outputs,
    })
  }

  // 根会话在前，子代理紧随其父；同类按最近变化排序。
  flights.sort((a, b) => {
    if (a.origin !== b.origin) return a.origin === 'root' ? -1 : 1
    const aStamp = (a.goal && a.goal.updatedAt) || a.createdAt
    const bStamp = (b.goal && b.goal.updatedAt) || b.createdAt
    return bStamp - aStamp
  })

  return flights
}

/**
 * 自动暂停：策略显式开启时才动作，且要求「目标 active + 当前没在跑 + 长时间无提交事件」。
 * 每次动作都记入处置历史与审计（verb=auto-pause），不做静默改动。
 * 在快照构建时惰性评估——因此它只在宿主被人/面板轮询时发生，不额外起定时器。
 */
function maybeAutoPause(ctx, flights, policy, now) {
  if (!policy || policy.autoPauseEnabled !== true) return 0
  const goalsSvc = service(ctx, 'goals')
  const agentsSvc = service(ctx, 'agents')
  if (typeof goalsSvc?.pause !== 'function' || typeof agentsSvc?.get !== 'function') return 0
  const limitMs = policy.autoPauseAfterMinutes * 60000
  let paused = 0
  for (const flight of flights) {
    const goal = flight.goal
    if (!goal || goal.phase !== 'active' || flight.running) continue
    if (!flight.lastEventAt || now - flight.lastEventAt < limitMs) continue
    const agent = attempt(() => agentsSvc.get(flight.sessionId), null)
    if (!agent) continue
    try {
      const view = goalsSvc.pause(agent, { id: goal.id, revision: goal.revision })
      recordAction({
        at: Date.now(),
        verb: 'auto-pause',
        sessionId: flight.sessionId,
        label: text(view && view.objective, 80),
        outcome: 'ok',
      })
      flight.goal = projectGoal(view)
      paused += 1
    } catch {
      /* 版本冲突或已不可暂停：跳过，不重试、不放大影响 */
    }
  }
  return paused
}

/**
 * 「接手」建议指令：每条待处置项预先填好一句可以直接发给 agent 的话。
 * 只是草稿，用户可在面板上改完再发——所以措辞要像人说的话，而不是机器命令。
 */
function suggestPromptFor(item) {
  const context = oneLine(item.detail, 180)
  const title = oneLine(item.title, 120)
  switch (item.code) {
    // 「在等你回答」没有建议指令：宿主里提问卡必须由人在会话里作答（选选项 / 填文字），
    // 从塔台发一条普通消息只会排到下一轮、解不开这个等待（0.12.15 真机验证过 queue 与 steer 都不行）。
    // 返回空串 → 面板不给「接手」，只留「打开会话」，免得让人以为发一句话就能放行。
    case 'question.waiting':
      return ''
    case 'goal.blocked':
      return '目标受阻：' + (title || '（原因未说明）') + '。请说明卡在哪、需要我做什么决定，然后继续推进。'
    case 'goal.paused':
      return '继续推进目标：' + (context || '（目标）')
    case 'goal.idle':
      return '目标「' + (context || '（目标）') + '」有一段时间没有新进展了。请说明当前进度，然后继续推进；如果被什么阻塞，直接说。'
    case 'flight.stalled':
      return '你还在执行吗？请说明当前进行到哪一步；如果卡住了，说明原因并给出下一步。'
    case 'job.failed':
      return '后台作业失败：' + (title || '（作业）') + '。请查看日志定位原因，修复后重试。'
    default:
      return '请说明当前进度，并继续推进。'
  }
}

/** 「需要你」只由确定性规则产生：没有模型、没有猜测、没有阈值玄学。 */
function collectAttention(flights, now, policy, questions) {
  const items = []
  // 待答排最前：agent 正卡着，不回答它就不动。
  const bySession = new Map()
  for (const flight of flights) bySession.set(flight.sessionId, flight)
  for (const question of questions || []) {
    const flight = bySession.get(question.sessionId)
    if (!flight) continue // 会话已不在跑，问题也就不成立
    items.push({
      level: 'urgent',
      code: 'question.waiting',
      sessionId: question.sessionId,
      label: flight.cwdName,
      title: '在等你回答：' + (question.summary || '（问题内容未捕获）'),
      detail: '回答之后 agent 才会继续',
      at: question.at,
    })
  }
  for (const flight of flights) {
    if (flight.goal && flight.goal.phase === 'blocked') {
      items.push({
        level: 'urgent',
        code: 'goal.blocked',
        sessionId: flight.sessionId,
        label: flight.cwdName,
        title: flight.goal.blockedMessage || '目标受阻，需要人判断',
        detail: flight.goal.objective,
        at: flight.goal.updatedAt || now,
      })
    }
    if (flight.goal && flight.goal.phase === 'paused') {
      items.push({
        level: 'waiting',
        code: 'goal.paused',
        sessionId: flight.sessionId,
        label: flight.cwdName,
        title: '目标已暂停，等你决定是否继续',
        detail: flight.goal.objective,
        at: flight.goal.updatedAt || now,
      })
    }
    if (flight.goal && flight.goal.phase === 'active' && !flight.running && flight.lastEventAt) {
      const idleMs = now - flight.lastEventAt
      const idleLimit = (policy ? policy.idleMinutes : 20) * 60000
      if (idleMs > idleLimit) {
        items.push({
          level: 'waiting',
          code: 'goal.idle',
          sessionId: flight.sessionId,
          label: flight.cwdName,
          title: '目标在推进，但已经有 ' + Math.round(idleMs / 60000) + ' 分钟没有动静',
          detail: flight.goal.objective,
          at: flight.lastEventAt,
        })
      }
    }
    // 假活检测：turn 还开着（面板显示「执行中」），但已经很久没有提交事件。
    // 和 goal.idle 是两件事：那个是「没在跑」，这个是「在跑却没动静」。
    // 长时间构建/下载本来就安静，所以只报 waiting，标题里也提示可能是长任务。
    if (flight.running && flight.lastEventAt && now - flight.lastEventAt > STALL_MS) {
      const stalledMinutes = Math.round((now - flight.lastEventAt) / 60000)
      items.push({
        level: 'waiting',
        code: 'flight.stalled',
        sessionId: flight.sessionId,
        label: flight.cwdName,
        title: '显示执行中，但已经有 ' + stalledMinutes + ' 分钟没有任何新事件',
        detail:
          (flight.goal && flight.goal.objective ? flight.goal.objective + ' · ' : '') +
          '长时间命令可能本来就安静；若一直不动，回会话看看是不是卡住了',
        at: flight.lastEventAt,
      })
    }
    for (const job of flight.jobs) {
      if (job.status !== 'failed') continue
      items.push({
        level: 'urgent',
        code: 'job.failed',
        sessionId: flight.sessionId,
        jobId: job.id,
        label: flight.cwdName,
        title: job.label + ' 失败',
        detail: job.detail || job.progress,
        at: job.finishedAt || job.startedAt || now,
      })
    }
  }
  items.sort((a, b) => {
    const rank = (item) => (item.level === 'urgent' ? 0 : 1)
    return rank(a) - rank(b) || b.at - a.at
  })
  // 可接手的每条都带一句建议指令（「接手」时预填，可改后发送）；没有指令的（在等你回答）就不带 prompt 字段
  const kept = items.slice(0, 20)
  for (const item of kept) {
    const draft = suggestPromptFor(item)
    if (draft) item.prompt = draft
  }
  return kept
}

async function collectSchedules(ctx, now) {
  const scheduleSvc = service(ctx, 'schedule')
  if (typeof scheduleSvc?.catalog !== 'function') return []
  const all = await attemptAsync(() => scheduleSvc.catalog(), [])
  if (!Array.isArray(all)) return []
  return all
    .filter((entry) => entry && entry.status !== 'ended')
    .map((entry) => ({
      id: String(entry.id ?? ''),
      title: text(entry.title, 160),
      status: String(entry.status ?? 'active'),
      kind: String(entry.kind ?? ''),
      scheduledAt: String(entry.scheduledAt ?? ''),
      targetKind: entry.target && entry.target.kind ? String(entry.target.kind) : 'session',
      targetSessionId: entry.target && entry.target.sessionId ? String(entry.target.sessionId) : '',
      lastDeliveredAt: entry.lastDelivery ? String(entry.lastDelivery.deliveredAt ?? '') : '',
    }))
    .filter((entry) => entry.id.length > 0)
    .sort((a, b) => {
      const aTime = Date.parse(a.scheduledAt)
      const bTime = Date.parse(b.scheduledAt)
      return (Number.isFinite(aTime) ? aTime : now) - (Number.isFinite(bTime) ? bTime : now)
    })
    .slice(0, 24)
}

async function buildSnapshot(ctx, options) {
  const now = Date.now()
  const policyInfo = loadPolicy()
  const policy = policyInfo.policy
  const flights = collectFlights(ctx, now)
  const autoPaused = maybeAutoPause(ctx, flights, policy, now)
  const questions = listPendingQuestions(now)
  const attention = collectAttention(flights, now, policy, questions)
  const schedules = options.lean ? [] : await collectSchedules(ctx, now)
  const counts = {
    live: flights.length,
    running: flights.filter((flight) => flight.running).length,
    goals: flights.filter((flight) => flight.goal !== null).length,
    urgent: attention.filter((item) => item.level === 'urgent').length,
    waiting: attention.filter((item) => item.level === 'waiting').length,
    jobs: flights.reduce(
      (total, flight) => total + flight.jobs.filter((job) => job.status === 'running' || job.status === 'stopping').length,
      0,
    ),
    schedules: schedules.filter((entry) => entry.status === 'active').length,
  }
  return {
    ok: true,
    at: now,
    version: PLUGIN_VERSION,
    caps: collectCapabilities(ctx),
    policy,
    policySources: policyInfo.sources,
    policyWarnings: policyInfo.warnings,
    autoPaused,
    questions,
    stream: { seen: eventStream.seen, lastAt: eventStream.lastAt, lastType: eventStream.lastType },
    counts,
    attention,
    flights: options.lean ? [] : flights,
    schedules,
    recent: options.lean ? [] : recentActions(),
  }
}

/**
 * 读一条后台作业的输出尾部。
 * 只读、不动游标（用 readAt 而不是 read），因此不会干扰模型自己的读取偏移。
 * 所有权由 jobs registry 用 caller sessionId 围栏，这里不做第二套鉴权。
 */
function readJobTail(ctx, jobId, sessionId, tail) {
  const jobsSvc = service(ctx, 'jobs')
  if (typeof jobsSvc?.get !== 'function' || typeof jobsSvc?.readAt !== 'function') {
    return { ok: false, error: '作业服务不可用' }
  }
  if (typeof jobId !== 'string' || jobId.length === 0) return { ok: false, error: '缺少作业 id' }
  const wanted = Number(tail)
  const size = Math.min(MAX_TAIL_BYTES, Math.max(200, Number.isFinite(wanted) && wanted > 0 ? wanted : 4000))
  const caller = typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : undefined
  try {
    const view = jobsSvc.get(jobId, caller)
    const total = Number(view && view.output && view.output.total) || 0
    const from = Math.max(0, total - size)
    const read = jobsSvc.readAt(jobId, from, caller)
    const chunks = read && Array.isArray(read.chunks) ? read.chunks : []
    let text = chunks.map((chunk) => (chunk && typeof chunk.text === 'string' ? chunk.text : '')).join('')
    if (text.length > 20000) text = text.slice(text.length - 20000)
    return {
      ok: true,
      job: {
        id: jobId,
        status: String((view && view.status) || ''),
        total,
        from,
        truncated: from > 0,
        lossy: Boolean(read && read.lossy),
      },
      text,
    }
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error) }
  }
}

/**
 * 三个动作，全部要求「活的 agent」+「用户提供的精确 rev/id」。
 * 没有乐观更新、没有批量执行：一次点击一个动作，失败原样回传。
 */
async function handleAction(ctx, body) {
  const action = typeof body?.action === 'string' ? body.action : ''
  const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
  const agentsSvc = service(ctx, 'agents')
  const agent = sessionId.length > 0 ? attempt(() => agentsSvc?.get?.(sessionId), null) : null

  if (action === 'goal.pause' || action === 'goal.resume' || action === 'goal.complete') {
    const goalsSvc = service(ctx, 'goals')
    if (!agent || typeof goalsSvc?.pause !== 'function') return { ok: false, error: '目标服务不可用，或该会话已不在运行' }
    const ref = { id: String(body?.goalId ?? ''), revision: Number(body?.revision) }
    if (ref.id.length === 0 || !Number.isFinite(ref.revision)) return { ok: false, error: '目标引用无效' }
    const verb = action.slice('goal.'.length)
    if (typeof goalsSvc[verb] !== 'function') return { ok: false, error: '目标服务不支持该动作' }
    try {
      const view = goalsSvc[verb](agent, ref)
      recordAction({
        at: Date.now(),
        verb,
        sessionId,
        label: text(view && view.objective, 80),
        outcome: 'ok',
      })
      return { ok: true, result: projectGoal(view) }
    } catch (error) {
      return { ok: false, error: String(error && error.message ? error.message : error) }
    }
  }

  if (action === 'goal.create') {
    const goalsSvc = service(ctx, 'goals')
    const objective = String(body?.objective ?? '').trim()
    if (!agent) return { ok: false, error: '该会话已不在运行' }
    if (typeof goalsSvc?.create !== 'function') return { ok: false, error: '宿主不支持创建目标' }
    if (objective.length === 0) return { ok: false, error: '目标内容不能为空' }
    if (objective.length > 500) return { ok: false, error: '目标内容过长（上限 500 字）' }
    const request = { objective }
    const rounds = Number(body?.maxGoalRounds)
    if (Number.isFinite(rounds) && rounds > 0) request.maxGoalRounds = Math.min(50, Math.max(1, Math.round(rounds)))
    try {
      const view = goalsSvc.create(agent, request)
      recordAction({ at: Date.now(), verb: 'create', sessionId, label: text(view && view.objective, 80), outcome: 'ok' })
      return { ok: true, result: projectGoal(view) }
    } catch (error) {
      return { ok: false, error: String(error && error.message ? error.message : error) }
    }
  }

  // 「接手」：从塔台向该会话发一条用户指令。走宿主公开的 sessionController.prompt，
  // 和用户在输入框里发消息是同一条路径（source 标成 user），不是往 agent 里塞私货。
  if (action === 'session.prompt') {
    const controller = service(ctx, 'sessionController')
    const message = String(body?.text ?? '').trim()
    if (!agent || sessionId.length === 0) return { ok: false, error: '该会话已不在运行' }
    if (typeof controller?.prompt !== 'function') return { ok: false, error: '宿主不支持从塔台发指令（缺少 sessionController.prompt）' }
    if (message.length === 0) return { ok: false, error: '指令内容不能为空' }
    if (message.length > 2000) return { ok: false, error: '指令过长（上限 2000 字）' }
    // 默认排队：agent 空闲时立刻开始，正在跑时等它这一轮结束再处理；不打断正在做的事。
    const mode = body?.mode === 'steer' ? 'steer' : 'queue'
    try {
      const ack = await controller.prompt(
        {
          requestId: 'tower-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10),
          sessionId,
          mode,
          content: [{ type: 'text', text: message }],
        },
        new AbortController().signal,
      )
      if (!ack || ack.accepted === false) return { ok: false, error: '宿主没有接受这条指令' }
      recordAction({ at: Date.now(), verb: 'prompt', sessionId, label: text(message, 80), outcome: mode })
      return { ok: true, result: { accepted: true, mode } }
    } catch (error) {
      return { ok: false, error: String(error && error.message ? error.message : error) }
    }
  }

  if (action === 'job.kill') {
    const jobsSvc = service(ctx, 'jobs')
    const jobId = String(body?.jobId ?? '')
    if (!agent || typeof jobsSvc?.kill !== 'function' || jobId.length === 0) {
      return { ok: false, error: '后台作业不可用，或该会话已不在运行' }
    }
    try {
      const before = attempt(() => jobsSvc.get(jobId, sessionId), null)
      const outcome = jobsSvc.kill(jobId, sessionId, '用户从塔台终止')
      recordAction({
        at: Date.now(),
        verb: 'kill',
        sessionId,
        label: text(before && before.label, 80),
        outcome: String(outcome),
      })
      return { ok: true, result: { outcome: String(outcome) } }
    } catch (error) {
      return { ok: false, error: String(error && error.message ? error.message : error) }
    }
  }

  if (action === 'audit.enable' || action === 'audit.disable') {
    const enabled = action === 'audit.enable'
    const written = writeAuditState({ enabled, updatedAt: Date.now() })
    if (!written) return { ok: false, error: '无法写入审计目录（权限或路径不可用）' }
    auditHeadCache = null
    return { ok: true, result: auditStatus() }
  }

  if (action === 'schedule.run') {
    const scheduleSvc = service(ctx, 'schedule')
    const scheduleId = String(body?.scheduleId ?? '')
    if (typeof scheduleSvc?.run !== 'function' || scheduleId.length === 0) {
      return { ok: false, error: '定时任务服务不可用' }
    }
    try {
      const result = await scheduleSvc.run({ id: scheduleId })
      let label = scheduleId
      try {
        if (typeof scheduleSvc.view === 'function') {
          const view = await scheduleSvc.view({ id: scheduleId })
          if (view && typeof view.title === 'string') label = text(view.title, 80)
        }
      } catch {
        /* 取标题失败不影响动作本身，退化成 id */
      }
      recordAction({
        at: Date.now(),
        verb: 'run',
        sessionId: '',
        label,
        outcome: String(result?.code ?? 'ok'),
      })
      return { ok: true, result: { code: String(result?.code ?? 'ok') } }
    } catch (error) {
      return { ok: false, error: String(error && error.message ? error.message : error) }
    }
  }

  return { ok: false, error: '未知动作' }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

/** 读取并解析 JSON 请求体；上限 64KiB，超限或非法一律 null。 */
function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    let total = 0
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > 64 * 1024) {
        finish(null)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        finish(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        finish(null)
      }
    })
    req.on('error', () => finish(null))
  })
}

/** 动作会改状态，所以 POST 只接受本机页面：有 Origin 就必须同源。 */
function isSameOrigin(req) {
  const origin = req.headers?.origin
  if (!origin) return true
  try {
    const originUrl = new URL(String(origin))
    const host = String(req.headers?.host || '')
    if (host.length > 0 && originUrl.host === host) return true
    return originUrl.hostname === '127.0.0.1' || originUrl.hostname === 'localhost'
  } catch {
    return false
  }
}

/**
 * 单一 node 风格路由同时承担 GET 与 POST。
 * 用 handler 而不是 resource：宿主的 resource 路由只服务 GET/HEAD，
 * POST 会在匹配前被 405 拦掉（真机实测），三个动作就没有入口了。
 */
async function handleRequest(ctx, req, res) {
  const method = String(req.method || 'GET').toUpperCase()

  if (method === 'GET' || method === 'HEAD') {
    try {
      const url = new URL(String(req.url || '/'), 'http://127.0.0.1')
      const jobId = url.searchParams.get('job')
      if (url.searchParams.has('job')) {
        sendJson(
          res,
          200,
          readJobTail(ctx, jobId, url.searchParams.get('session') || '', url.searchParams.get('tail')),
        )
        return
      }
      if (url.searchParams.has('weekly')) {
        const weekly = await buildWeeklyReport(ctx)
        if (url.searchParams.get('format') === 'html') {
          const stamp = new Date(Number(weekly.generatedAt) || Date.now()).toISOString().slice(0, 19).replace(/[:T]/g, '-')
          const body = buildReportHtmlDocument(weekly.markdown, {
            title: '本周小结',
            generatedAt: stamp,
            version: weekly.version,
          })
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'content-disposition': 'attachment; filename="tower-weekly-' + stamp + '.html"',
            'cache-control': 'no-store',
          })
          res.end(body)
          return
        }
        sendJson(res, 200, weekly)
        return
      }
      if (url.searchParams.has('report')) {
        const report = await buildShiftReport(ctx, url.searchParams.get('hours'))
        if (url.searchParams.get('format') === 'html') {
          const stamp = new Date(Number(report.generatedAt) || Date.now()).toISOString().slice(0, 19).replace(/[:T]/g, '-')
          const body = buildReportHtmlDocument(report.markdown, {
            generatedAt: stamp,
            version: report.version,
          })
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'content-disposition': 'attachment; filename="tower-report-' + stamp + '.html"',
            'cache-control': 'no-store',
          })
          res.end(body)
          return
        }
        sendJson(res, 200, report)
        return
      }
      if (url.searchParams.has('audit')) {
        if (url.searchParams.has('download')) {
          const body = auditDownload()
          res.writeHead(200, {
            'content-type': 'application/x-ndjson; charset=utf-8',
            'content-disposition': 'attachment; filename="tower-audit.jsonl"',
            'cache-control': 'no-store',
          })
          res.end(body)
          return
        }
        if (url.searchParams.has('verify')) {
          sendJson(res, 200, { ok: true, status: auditStatus(), verify: auditVerify() })
          return
        }
        sendJson(res, 200, { ok: true, status: auditStatus() })
        return
      }
      if (url.searchParams.has('history')) {
        sendJson(res, 200, await collectJobHistory(ctx, url.searchParams.get('limit'), url.searchParams.get('window')))
        return
      }
      if (url.searchParams.has('closed')) {
        sendJson(res, 200, await collectClosedGoals(ctx, url.searchParams.get('limit')))
        return
      }
      const lean = url.searchParams.get('counts') === '1'
      sendJson(res, 200, await buildSnapshot(ctx, { lean }))
    } catch (error) {
      sendJson(res, 500, { ok: false, error: String(error && error.message ? error.message : error) })
    }
    return
  }

  if (method === 'POST') {
    if (!isSameOrigin(req)) {
      sendJson(res, 403, { ok: false, error: 'origin-rejected' })
      return
    }
    const body = await readJsonBody(req)
    if (body === null) {
      sendJson(res, 400, { ok: false, error: 'body-invalid' })
      return
    }
    try {
      sendJson(res, 200, await handleAction(ctx, body))
    } catch (error) {
      sendJson(res, 500, { ok: false, error: String(error && error.message ? error.message : error) })
    }
    return
  }

  res.writeHead(405, { allow: 'GET, HEAD, POST', 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }))
}

export function apply(ctx) {
  let connection = null
  // 根 ctx 订阅：宿主的 agent 作用域会过滤事件，挂 agent 内就收不到别的会话。
  try {
    ctx.on('session/event', (session, event) => {
      try {
        noteSessionEvent(String(session && session.id ? session.id : ''), event)
      } catch {
        /* 单条事件解析失败不影响值守 */
      }
    })
  } catch {
    /* 没有该事件（老宿主）：待答队列保持为空，其它功能不受影响 */
  }

  const route = {
    kind: 'prefix',
    path: API_PREFIX,
    handler: (req, res) => {
      if (rejectUntrusted(req, res, connection)) return
      return handleRequest(ctx, req, res)
    },
  }

  try {
    ctx.inject(['connection?'], (inner) => {
      connection = inner.connection ?? (typeof inner.get === 'function' ? inner.get('connection') : null)
    })
  } catch {
    /* 旧宿主没有 connection：保持原行为 */
  }

  ctx.effect(() => ctx.webServer.register(route))
}

/**
 * 仅供本仓库的离线冒烟测试使用：不参与宿主装配。
 * 有了它，「快照形状」和「动作分发」可以在没有真机 boot 的情况下被断言。
 */
export const __internal = { buildSnapshot, handleAction, collectAttention, suggestPromptFor, projectGoal, projectJob, isJobFailure, exitCodeOfDetail, handleRequest, readJobTail, recentActions, collectCapabilities, readGoalFromEvents, collectClosedGoals, readJobsFromEvents, collectJobHistory, collectDailyActivity, readOutputsFromEvents, outputPathsOfCall, patchPathsOf, OUTPUT_KIND_LABELS, IDLE_MS, auditStatus, auditVerify, appendAudit, buildShiftReport, buildWeeklyReport, readPolicy, normalizePolicy, maybeAutoPause, readLedgerCosts, noteSessionEvent, listPendingQuestions, PENDING_QUESTION_TTL, markdownToHtml, loadPolicy, TEAM_POLICY_FILE, resetPolicyCache }
