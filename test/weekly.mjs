/**
 * 本周小结测试：最近 7 天「放行了什么 / 什么卡最久 / 失败热点」。
 * 用临时 DSH_HOME 隔离（审计日志不落到真实目录）。
 * 运行：node test/weekly.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const sandbox = mkdtempSync(join(tmpdir(), 'tower-weekly-'))
process.env.DSH_HOME = sandbox
const { __internal } = await import('../index.js')

const assert = (condition, message) => {
  if (!condition) {
    console.error('FAIL: ' + message)
    process.exitCode = 1
  } else {
    console.log('ok  ' + message)
  }
}

const now = Date.now()
const DAY = 86400000

function sessionSnap(id, cwd, events) {
  return {
    header: { id, createdAt: now - 2 * 3600000, cwd, isSeeded: false },
    revision: 'r-' + id,
    events,
  }
}

const sessions = [
  sessionSnap('s-tower', '/tmp/tower', [
    // 59 分钟完成 → 本周耗时最长
    { type: 'job/registered', time: now - 3600000, data: { jobId: 'bash-w1', label: 'pnpm build', startedAt: now - 3600000 } },
    { type: 'job/settled', time: now - 60000, data: { jobId: 'bash-w1', label: 'pnpm build', startedAt: now - 3600000, finishedAt: now - 60000, status: 'completed' } },
    // 1 分钟失败
    { type: 'job/registered', time: now - 500000, data: { jobId: 'bash-w2', label: 'pnpm test', startedAt: now - 500000 } },
    { type: 'job/settled', time: now - 440000, data: { jobId: 'bash-w2', label: 'pnpm test', startedAt: now - 500000, finishedAt: now - 440000, status: 'failed', detail: 'exit code: 1' } },
  ]),
  sessionSnap('s-api', '/tmp/api', [
    // 同名失败第二条（验证按作业名聚合）
    { type: 'job/registered', time: now - 100000, data: { jobId: 'bash-w3', label: 'pnpm test', startedAt: now - 100000 } },
    { type: 'job/settled', time: now - 40000, data: { jobId: 'bash-w3', label: 'pnpm test', startedAt: now - 100000, finishedAt: now - 40000, status: 'failed', detail: 'exit code: 2' } },
    // 终止
    { type: 'job/registered', time: now - 30000, data: { jobId: 'bash-w4', label: 'curl health', startedAt: now - 30000 } },
    { type: 'job/settled', time: now - 10000, data: { jobId: 'bash-w4', label: 'curl health', startedAt: now - 30000, finishedAt: now - 10000, status: 'killed' } },
    // 8 天前：不应计入本周
    { type: 'job/registered', time: now - 8 * DAY, data: { jobId: 'bash-old', label: 'old job', startedAt: now - 8 * DAY } },
    { type: 'job/settled', time: now - 8 * DAY + 5000, data: { jobId: 'bash-old', label: 'old job', startedAt: now - 8 * DAY, finishedAt: now - 8 * DAY + 5000, status: 'completed' } },
  ]),
]

const ctx = {
  get(name) {
    if (name === 'sessionPersistence') {
      return {
        list: async () => sessions.map((s) => ({ header: s.header, revision: s.revision })),
        open: async (id) => {
          const found = sessions.find((s) => s.header.id === id)
          return {
            read: async () => ({ events: found ? found.events : [] }),
            close: async () => {},
          }
        },
      }
    }
    return null
  },
}

// ---------- 1) 无审计记录时的周报 ----------
const week = await __internal.buildWeeklyReport(ctx, now)
assert(week.ok === true, '周报生成成功')
const md = week.markdown
assert(md.indexOf('# 本周小结') === 0, '标题在首行')
assert(md.indexOf('最近 7 天') >= 0 && md.indexOf('塔台版本：') >= 0, '带范围与版本')
assert(md.indexOf('后台作业：完成（放行）1 · 失败 2 · 终止 1 · 合计 4') >= 0, '汇总正确：旧作业不计入，完成/失败/终止都对')
assert(md.indexOf('人工处置（本机审计）：无记录') >= 0, '没开审计时如实写无记录')
assert(md.indexOf('## 二、卡最久') >= 0 && md.indexOf('1. 59 分 0 秒 · pnpm build · 已完成 · tower') >= 0, '卡最久按耗时倒序，第一名正确')
assert(week.slowest.length === 3 && week.slowest[0].label === 'pnpm build', 'slowest 返回 3 条且首条是 pnpm build')
assert(md.indexOf('## 三、失败热点') >= 0 && md.indexOf('pnpm test × 2') >= 0, '失败热点按作业名聚合成 × 2')
assert(md.indexOf('exit code: 2') >= 0, '失败热点带最近一次的退出码')
assert(md.indexOf('- 合计 4 条：完成 1 · 失败 2 · 终止 1') >= 0, '每日趋势合计正确')
assert(md.indexOf('- 口径') >= 0 || md.indexOf('## 五、口径') >= 0, '带口径说明')
assert(md.indexOf('不读对话内容、不写盘') >= 0, '声明不读对话、不写盘')

// ---------- 2) 开启审计后：人工处置计入 ----------
await __internal.handleAction({ get: () => null }, { action: 'audit.enable' })
__internal.appendAudit({ at: now - 5000, verb: 'resume', sessionId: 's-tower', label: '目标', outcome: 'ok' })
__internal.appendAudit({ at: now - 4000, verb: 'prompt', sessionId: 's-tower', label: '作业', outcome: 'ok' })
__internal.appendAudit({ at: now - 3000, verb: 'complete', sessionId: 's-tower', label: '目标', outcome: 'ok' })
__internal.appendAudit({ at: now - 2000, verb: 'pause', sessionId: 's-tower', label: '目标', outcome: 'ok' })
__internal.appendAudit({ at: now - 1000, verb: 'kill', sessionId: 's-tower', label: '作业', outcome: 'requested' })
__internal.appendAudit({ at: now - 9 * DAY, verb: 'resume', sessionId: 's-tower', label: '旧动作', outcome: 'ok' })
const week2 = await __internal.buildWeeklyReport(ctx, now)
assert(week2.human.release === 3 && week2.human.pause === 1 && week2.human.kill === 1, '人工处置统计：放行 3 / 暂停 1 / 终止 1（9 天前的不计）')
assert(week2.markdown.indexOf('人工处置（本机审计）：放行 3 次（继续 1 · 发指令 1 · 立即执行 0 · 完成 1）· 暂停 1 · 终止 1') >= 0, '周报里的人工处置行正确')
await __internal.handleAction({ get: () => null }, { action: 'audit.disable' })

// ---------- 3) 服务全缺：不炸，如实写无 ----------
const empty = await __internal.buildWeeklyReport({ get: () => null }, now)
assert(empty.ok === true, '服务全缺仍能生成周报')
assert(empty.markdown.indexOf('会话持久化服务不可用') >= 0, '缺持久化服务时如实写原因')
assert(empty.markdown.indexOf('本周没有可计算耗时的已收口作业') >= 0 && empty.markdown.indexOf('本周没有失败的后台作业') >= 0, '缺数据时各小节写无而不是报错')

rmSync(sandbox, { recursive: true, force: true })
console.log(process.exitCode ? '\nWEEKLY FAILED' : '\nWEEKLY PASSED')