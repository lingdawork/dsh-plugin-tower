/**
 * 渲染冒烟测试：用一个玩具 React 把面板组件树整棵跑一遍。
 *
 * 它不验证「好不好看」，只验证「会不会炸」——未定义变量、错位的 props、
 * 在渲染期调用不存在的函数，这些都会被它逮到（真机上就是白屏）。
 *
 * 用一个假 store 直接喂「有数据的快照」，因此能覆盖：
 * 状态行 / 航班卡（有目标 + 无目标 + 子代理）/ 待处置（受阻 + 失败）/
 * 后台作业行 / 定时行 / 空态 / 页脚。
 *
 * 运行：node test/render.mjs
 */
import { readFileSync } from 'node:fs'

// ---- 玩具 React：支持函数组件、类组件、Fragment、useState/useEffect/useCallback/useRef ----
let hooks = []
let hookIndex = 0

class FakeComponent {
  constructor(props) {
    this.props = props
    this.state = {}
  }
  setState(patch) {
    this.state = Object.assign({}, this.state, patch)
  }
}

const FakeReact = {
  Component: FakeComponent,
  Fragment: Symbol('Fragment'),
  createElement(type, props, ...children) {
    const merged = Object.assign({}, props || {})
    if (children.length === 1) merged.children = children[0]
    else if (children.length > 1) merged.children = children
    return { __el: true, type, props: merged }
  },
  useState(initial) {
    const index = hookIndex++
    if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial
    return [hooks[index], () => {}]
  },
  useEffect() {},
  useCallback(fn) {
    return fn
  },
  useRef(initial) {
    const index = hookIndex++
    if (!(index in hooks)) hooks[index] = { current: initial }
    return hooks[index]
  },
}
FakeComponent.prototype.isReactComponent = true

// ---- 载入 client.js 并取到模块 ----
const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
let captured = null
const fakeWindow = {
  __ModuleLoader__: {
    load(mod) {
      captured = mod
    },
  },
  navigator: { language: 'zh-CN' },
  localStorage: {
    store: new Map(),
    getItem(key) {
      return this.store.has(key) ? this.store.get(key) : null
    },
    setItem(key, value) {
      this.store.set(key, String(value))
    },
  },
  setTimeout: (fn, ms) => setTimeout(fn, ms),
}
const fakeDocument = { hidden: false, addEventListener() {}, removeEventListener() {} }

new Function('window', 'document', 'navigator', src)(fakeWindow, fakeDocument, fakeWindow.navigator)
const mod = captured.factory((name) => {
  if (name === 'react') return FakeReact
  throw new Error('unexpected require: ' + name)
})

// ---- 玩具渲染器 ----
const text = []
const propBag = []
let elementCount = 0

function walk(node) {
  if (node === null || node === undefined || node === false) return
  if (typeof node === 'string' || typeof node === 'number') {
    text.push(String(node))
    return
  }
  if (Array.isArray(node)) {
    for (const child of node) walk(child)
    return
  }
  if (typeof node !== 'object' || !node.__el) return

  const { type, props } = node
  if (props) propBag.push(props)
  if (typeof type === 'function') {
    elementCount += 1
    const isClass = type.prototype && type.prototype.isReactComponent
    if (isClass) {
      const instance = new type(props)
      instance.props = props
      walk(instance.render())
      return
    }
    const savedHooks = hooks
    const savedIndex = hookIndex
    hooks = []
    hookIndex = 0
    try {
      walk(type(Object.assign({}, props)))
    } finally {
      hooks = savedHooks
      hookIndex = savedIndex
    }
    return
  }
  if (type === FakeReact.Fragment) {
    walk(props.children)
    return
  }
  if (typeof type === 'string') walk(props.children)
}

// ---- 构造「有数据」的快照 ----
const now = Date.now()
const snapshot = {
  ok: true,
  loading: false,
  error: '',
  at: now,
  version: '0.1.6',
  caps: { agents: true, goals: true, goalCreate: true, jobs: true, log: true, schedule: true, sessions: true, prompt: true },
  policy: { idleMinutes: 20, historyHours: 24, historyLimit: 20, notifyOnlyUrgent: true, autoPauseEnabled: false, autoPauseAfterMinutes: 45 },
  counts: { live: 3, running: 1, goals: 1, urgent: 1, waiting: 1, jobs: 2, schedules: 1 },
  attention: [
    {
      level: 'urgent',
      code: 'goal.blocked',
      sessionId: 'session-a',
      label: 'tower',
      title: '目标受阻：缺少宿主接口凭证',
      detail: '把右侧栏插件做成可交付的产品',
      prompt: '目标受阻：缺少宿主接口凭证。请说明卡在哪、需要我做什么决定，然后继续推进。',
      at: now - 180000,
    },
    {
      level: 'urgent',
      code: 'job.failed',
      sessionId: 'session-a',
      jobId: 'bash-1',
      label: 'tower',
      title: 'pnpm build 失败',
      detail: 'exit 1',
      at: now - 60000,
    },
    {
      level: 'waiting',
      code: 'goal.idle',
      sessionId: 'session-c',
      label: 'project',
      title: '目标在推进，但已经有 25 分钟没有动静',
      detail: '整理迁移脚本',
      at: now - 1500000,
    },
    {
      level: 'waiting',
      code: 'goal.paused',
      sessionId: 'session-b',
      label: 'project',
      title: '目标已暂停，等你决定是否继续',
      detail: '整理迁移脚本',
      at: now - 30000,
    },
  ],
  flights: [
    {
      sessionId: 'session-a',
      short: 'aaaaaaaaaa',
      cwd: '/tmp/tower',
      cwdName: 'tower',
      agentPreset: 'cordis',
      origin: 'root',
      parentSession: '',
      createdAt: now - 3600000,
      turn: 8,
      running: true,
      lastEventAt: now - 12 * 60000,
      goal: {
        id: 'goal-1',
        revision: 4,
        objective: '把右侧栏插件做成可交付的产品',
        phase: 'active',
        roundsStarted: 7,
        maxGoalRounds: 20,
        activation: 'armed',
        blockedCode: '',
        blockedMessage: '',
        updatedAt: now - 120000,
      },
      jobs: [
        { id: 'bash-1', label: 'pnpm build', kind: 'bash', status: 'failed', progress: '', detail: 'exit 1', startedAt: now - 90000, finishedAt: now - 60000, outputBytes: 4096 },
        { id: 'bash-2', label: 'pnpm test', kind: 'bash', status: 'running', progress: 'running 12/40', detail: '', startedAt: now - 40000, finishedAt: 0, outputBytes: 8192 },
      ],
      outputs: [
        { path: '/tmp/tower/docs/周报.docx', name: '周报.docx', kind: 'present', at: now - 120000, count: 2 },
        { path: '/tmp/tower/README.md', name: 'README.md', kind: 'write', at: now - 600000, count: 1 },
      ],
    },
    {
      sessionId: 'session-b',
      short: 'bbbbbbbbbb',
      cwd: '/tmp/project',
      cwdName: 'project',
      agentPreset: 'standard',
      origin: 'root',
      parentSession: '',
      createdAt: now - 7200000,
      lastEventAt: now - 26 * 60000,
      turn: 3,
      running: false,
      goal: {
        id: 'goal-2',
        revision: 1,
        objective: '整理迁移脚本',
        phase: 'paused',
        roundsStarted: 2,
        maxGoalRounds: 10,
        activation: 'disarmed',
        blockedCode: '',
        blockedMessage: '',
        updatedAt: now - 300000,
      },
      jobs: [],
    },
    {
      sessionId: 'session-c',
      short: 'cccccccccc',
      cwd: '/tmp/project',
      cwdName: 'project',
      agentPreset: 'standard',
      origin: 'subagent',
      parentSession: 'session-b',
      createdAt: now - 600000,
      lastEventAt: now - 3 * 60000,
      turn: 1,
      running: false,
      goal: null,
      jobs: [],
    },
  ],
  recent: [
    { at: now - 5000, verb: 'pause', sessionId: 'session-a', label: '把右侧栏插件做成可交付的产品', outcome: 'ok' },
    { at: now - 90000, verb: 'kill', sessionId: 'session-a', label: 'pnpm build', outcome: 'requested' },
  ],
  schedules: [
    {
      id: 'sched-1',
      title: '每日站会纪要',
      status: 'active',
      kind: 'daily',
      scheduledAt: new Date(now + 600000).toISOString(),
      targetKind: 'session',
      targetSessionId: 'session-a',
      lastDeliveredAt: '',
    },
  ],
}

const fakeStore = {
  get: () => snapshot,
  subscribe: () => () => {},
  wantFull: () => {},
  refresh: async () => {},
}

// 预置折叠状态：让「审计」分区默认展开，才能看到策略行
fakeWindow.localStorage.setItem('dsh-tower.sections.v1', JSON.stringify({ audit: true, weekly: true }))

const t = mod.__test.makeT('zh')
const Panel = mod.__test.makePanel({ get: () => null }, t, fakeStore)

// ---- 跑渲染 ----
const assert = (condition, message) => {
  if (!condition) {
    console.error('FAIL: ' + message)
    process.exitCode = 1
  } else {
    console.log('ok  ' + message)
  }
}

let threw = null
try {
  walk(Panel({ sessionId: 'session-a' }))
} catch (error) {
  threw = error
}
assert(threw === null, '面板渲染不抛异常' + (threw ? '（' + threw.message + '）' : ''))

const joined = text.join('|')
assert(elementCount > 40, '组件树规模合理（' + elementCount + ' 个组件）')
assert(joined.indexOf('塔台') >= 0, '渲染出标题')
assert(joined.indexOf('在飞') >= 0 && joined.indexOf('待处置') >= 0, '渲染出状态行')
assert(joined.indexOf('需要你') >= 0, '渲染出「需要你」分区')
assert(joined.indexOf('目标受阻：缺少宿主接口凭证') >= 0, '渲染出受阻原因')
assert(joined.indexOf('把右侧栏插件做成可交付的产品') >= 0, '渲染出目标原文')
assert(joined.indexOf('暂停') >= 0 && joined.indexOf('完成') >= 0, '渲染出目标动作')
assert(joined.indexOf('pnpm build') >= 0, '渲染出后台作业')
assert(joined.indexOf('日志') >= 0, '渲染出日志入口')
assert(joined.indexOf('终止') >= 0, '渲染出终止按钮')
assert(joined.indexOf('每日站会纪要') >= 0, '渲染出定时任务')
assert(joined.indexOf('立即执行') >= 0, '渲染出立即执行')
assert(joined.indexOf('本周小结') >= 0, '渲染出本周小结分区')
assert(joined.indexOf('最近 7 天') >= 0 && joined.indexOf('一页可直接贴周报') >= 0, '本周小结展开后有窗口与说明')
assert(joined.indexOf('子代理') >= 0, '渲染出子代理标记')
assert(joined.indexOf('无目标') >= 0, '渲染出无目标标记')
assert(joined.indexOf('建目标') >= 0, '无目标卡片给出「建目标」入口')
assert(joined.indexOf('当前') >= 0, '渲染出当前会话标记')
assert(joined.indexOf('第 8 轮') >= 0, '渲染出轮次元信息')
assert(joined.indexOf('本机只读快照') >= 0, '渲染出页脚')
assert(joined.indexOf('最近处置') >= 0, '渲染出「最近处置」分区')
assert(joined.indexOf('v0.1.6') >= 0, '页脚渲染出版本号')
// 本轮新增：搜索、批量处置、静默/卡住标记
assert(propBag.some((p) => p.placeholder === '搜索工作区 / 目标'), '多会话时渲染出搜索框')
assert(joined.indexOf('全部暂停') >= 0 || joined.indexOf('全部继续') >= 0, '多会话时渲染出批量处置入口')
assert(/静默 \d+ 分钟/.test(joined), '航班卡渲染出静默时长')
assert(joined.indexOf('可能卡住') >= 0, '执行中长时间无事件 → 渲染「可能卡住」')
assert(joined.indexOf('较上次') < 0, '报告未加载时不显示环比')
assert(joined.indexOf('已收场') >= 0, '渲染出「已收场」分区')
assert(joined.indexOf('作业历史') >= 0, '渲染出「作业历史」分区')
assert(joined.indexOf('审计') >= 0, '渲染出「审计」分区')
assert(joined.indexOf('值守报告') >= 0, '渲染出「值守报告」分区')
assert(joined.indexOf('策略：闲置') >= 0, '审计分区里渲染出策略行')
assert(joined.indexOf('没有动静') >= 0, '渲染出空转提示')
assert(joined.indexOf('通知') >= 0, '头部渲染出通知开关')
assert(joined.indexOf('2 个产出') >= 0, '航班卡渲染出产出数量')
assert(joined.indexOf('周报.docx +1') >= 0, '产出摘要显示最近文件名与其余数量')
assert(joined.indexOf('已复制路径') < 0, '未点击时不显示复制提示')
// 本轮新增：待处置「接手」（内联发指令）
assert(joined.indexOf('接手') >= 0, '待处置项渲染出「接手」入口')
assert(joined.indexOf('发送') < 0, '未点接手时不显示内联发送框')
assert(propBag.some((p) => typeof p.title === 'string' && p.title.indexOf('直接给这个会话发一句指令') >= 0), '接手按钮带说明提示')
// 本轮新增：失败作业行也能「接手」（把查因/复跑指令发回那条作业所在的会话）
const jobTakeoverTitle = '把一句查因/复跑指令直接发回这个会话，不用切过去'
assert(propBag.some((p) => p.title === jobTakeoverTitle), '失败作业行渲染出「接手」入口')
const failedRowCount = propBag.filter((p) => p.title === jobTakeoverTitle).length
assert(failedRowCount >= 1, '只有失败作业给接手，运行中的作业不给（实际 ' + failedRowCount + '）')
// 单独再渲染一次并清空收集器，确认一条失败作业只出一个接入口
propBag.length = 0
walk(Panel({ sessionId: 'session-a' }))
const failedRowCount2 = propBag.filter((p) => p.title === jobTakeoverTitle).length
// Button 组件会把 title 透传给原生 button，所以一个接入口会在 propBag 里出现 2 次
assert(failedRowCount2 === 2, '单次渲染里失败作业的接入口只有一个（实际 ' + failedRowCount2 / 2 + '）')
assert(joined.indexOf('刚才那条后台作业失败了') < 0, '未点接手时不预填文案')
// 0.12.16：首次上手卡片 / 降噪按钮 / 同会话合并 / 值班自检
assert(joined.indexOf('三步看懂塔台') >= 0, '首次（三步未做完）渲染出上手卡片')
assert(joined.indexOf('试一次') >= 0, '有活会话且宿主能发指令时渲染「试一次」')
assert(joined.indexOf('忽略本次') >= 0 && joined.indexOf('静音 1 小时') >= 0, '每条待处置渲染「忽略本次」「静音 1 小时」')
assert(joined.indexOf('同一会话还有 1 条') >= 0, '同一会话的两条待处置默认合并成一条 + 折叠计数')
assert(joined.indexOf('值班自检') >= 0, '渲染出「值班自检」分区')

// 全部待处置都被收起时：「需要你」区块仍在并保留恢复入口（0.12.16 真机逮到过区块整个消失、收起后没法恢复）
const ignoredAll = {}
for (const item of snapshot.attention) ignoredAll[mod.__test.attentionKeyOf(item)] = now
fakeWindow.localStorage.setItem('dsh-tower.ignored.v1', JSON.stringify(ignoredAll))
const HiddenPanel = mod.__test.makePanel({ get: () => null }, t, fakeStore)
text.length = 0
elementCount = 0
let hiddenThrew = null
try {
  walk(HiddenPanel({ sessionId: 'session-a' }))
} catch (error) {
  hiddenThrew = error
}
const hiddenJoined = text.join('|')
assert(hiddenThrew === null, '全部收起时渲染不抛异常' + (hiddenThrew ? '（' + hiddenThrew.message + '）' : ''))
assert(hiddenJoined.indexOf('已收起 ' + snapshot.attention.length + ' · 恢复') >= 0, '全部收起后仍保留「已收起 N · 恢复」入口')
assert(hiddenJoined.indexOf('没有需要你判断的事') >= 0, '全部收起后区块内写明当前没有待处置')
assert(hiddenJoined.indexOf('忽略本次') < 0, '被收起的条目不渲染动作按钮')
fakeWindow.localStorage.store.delete('dsh-tower.ignored.v1')

// 空快照也要能渲染（新装用户第一眼）：全新 = 先看到「三步看懂塔台」
const emptyStore = {
  get: () => ({ ok: true, loading: false, error: '', at: now, counts: { live: 0, running: 0, urgent: 0, jobs: 0, schedules: 0 }, attention: [], flights: [], schedules: [] }),
  subscribe: () => () => {},
  wantFull: () => {},
  refresh: async () => {},
}
const EmptyPanel = mod.__test.makePanel({ get: () => null }, t, emptyStore)
text.length = 0
elementCount = 0
let emptyThrew = null
try {
  walk(EmptyPanel({ sessionId: 'session-a' }))
} catch (error) {
  emptyThrew = error
}
const emptyJoined = text.join('|')
assert(emptyThrew === null, '空快照渲染不抛异常' + (emptyThrew ? '（' + emptyThrew.message + '）' : ''))
assert(emptyJoined.indexOf('三步看懂塔台') >= 0, '全新用户空态先看到「三步看懂塔台」')
assert(emptyJoined.indexOf('先在左侧打开或新建一个会话') >= 0, '没有活会话时引导去开会话，而不是给一个点不动的按钮')
assert(emptyJoined.indexOf('给这件事建一个目标') < 0, '上手卡片在时不重复渲染空态起手式')

// 点过「不再提示」后：回到原来的空态起手式
fakeWindow.localStorage.setItem('dsh-tower.onboard.v1', JSON.stringify({ dismissed: true, sent: false, takeover: false, report: false }))
text.length = 0
walk(EmptyPanel({ sessionId: 'session-a' }))
const emptyJoined2 = text.join('|')
assert(emptyJoined2.indexOf('三步看懂塔台') < 0, '点过「不再提示」后不再出现上手卡片')
assert(emptyJoined2.indexOf('塔台安静') >= 0, '空态渲染出标题')
assert(emptyJoined2.indexOf('给这件事建一个目标') >= 0, '空态渲染出起手式')
fakeWindow.localStorage.store.delete('dsh-tower.onboard.v1')

// 降级场景：宿主缺 schedule / jobs
const degradedStore = {
  get: () => Object.assign({}, snapshot, { caps: { agents: true, goals: true, jobs: false, log: false, schedule: false, sessions: true } }),
  subscribe: () => () => {},
  wantFull: () => {},
  refresh: async () => {},
}
const DegradedPanel = mod.__test.makePanel({ get: () => null }, t, degradedStore)
text.length = 0
elementCount = 0
propBag.length = 0
let degradedThrew = null
try {
  walk(DegradedPanel({ sessionId: 'session-a' }))
} catch (error) {
  degradedThrew = error
}
const degradedJoined = text.join('|')
assert(degradedThrew === null, '降级快照渲染不抛异常' + (degradedThrew ? '（' + degradedThrew.message + '）' : ''))
assert(degradedJoined.indexOf('3 项不可用') >= 0, '页脚显示降级项数')
assert(!propBag.some((p) => typeof p.title === 'string' && p.title.indexOf('直接给这个会话发一句指令') >= 0), '宿主没有 sessionController.prompt 时不给「接手」按钮')
assert(degradedJoined.indexOf('值班自检') >= 0 && degradedJoined.indexOf('缺：') >= 0, '降级时值班自检自动展开并写明缺哪项')
assert(degradedJoined.indexOf('未开') >= 0, '值班自检写明通知未开')
assert(degradedJoined.indexOf('当前宿主不支持从面板发指令') >= 0, '缺发指令能力时上手卡片改为「复制指令」说明')

console.log(process.exitCode ? '\nRENDER FAILED' : '\nRENDER PASSED')
