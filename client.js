/**
 * dsh-plugin-tower —— Client half（右侧栏 tab + 输入框入口）
 *
 * 形态：宿主 dsh-client-modules 把所有插件 client.js 原样拼成一个 classic script，
 * 所以这里**不能出现 import / export**，只有一次 window.__ModuleLoader__.load()。
 *
 * 契约来源（已在本机核实的两处）：
 *   - 类型登记：ctx.sidebarRightTabs.register({ id, kind, title(), priority, guide })
 *   - 正文/标题 seat：ctx.slots.inject('sidebar.right.pane.tab', ...) +
 *                    register({ name, key: <type.id> }, Component)
 *   两者都由 @deepseek-ai/dsh-client-ui-sidebar-right 声明；本插件只做消费方。
 *
 * 数据通道：同源 HTTP GET/POST /dsh-tower/api（Host 半现取现算，不落盘）。
 *   面板关掉即停止轮询：tab 的 keepMounted 为 false，入口按钮单独走 counts=1 轻量包。
 */

window.__ModuleLoader__.load({
  id: 'dsh-plugin-tower',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** 类型 id 同时是两个 keyed seat 的 key。 */
    const ID = 'dsh-plugin-tower'
    /** tab 类型判别串：openTab(KIND) 用的就是它。 */
    const KIND = 'tower.supervision'
    const API = '/dsh-tower/api'

    const EMPTY_COUNTS = { live: 0, running: 0, goals: 0, urgent: 0, waiting: 0, jobs: 0, schedules: 0 }

    // #region i18n
    const DICT = {
      zh: {
        title: '塔台',
        'guide.desc': '全机 agent 的目标、后台作业与定时任务：谁在飞、谁在等你、由你放行',
        'entry.label': '打开塔台',
        'head.sub': '全机运行值守',
        'head.auto': '自动刷新',
        'head.refresh': '刷新',
        'strip.live': '在飞',
        'strip.running': '执行中',
        'strip.urgent': '待处置',
        'strip.jobs': '后台',
        'strip.schedules': '定时',
        'section.attention': '需要你',
        'section.flights': '航班',
        'section.jobs': '后台作业',
        'section.schedules': '定时航班',
        'caps.degraded': '{n} 项不可用',
        'caps.policyWarn': '策略有警告',
        'caps.hint': '这些区块会显示为空，不是你操作错了——是宿主没有提供对应服务。',
        'caps.unavailable': '{name}不可用',
        'caps.ok': '宿主接口齐全',
        'cap.agents': 'Agent',
        'cap.goals': '目标',
        'cap.jobs': '作业',
        'cap.log': '作业日志',
        'cap.schedule': '定时',
        'cap.sessions': '会话',
        'policy.line': '策略：闲置 {idle} 分钟判空转 · 历史窗口 {hours} 小时 · 自动暂停{auto}',
        'policy.autoOn': '开（超 {n} 分钟）',
        'policy.autoOff': '关',
        'policy.path': '策略文件（可选，改完即生效，无需重启）：$DSH_HOME/.dsh/tower/policy.json',
        'section.report': '值守报告',
        'report.loading': '生成中…',
        'report.failed': '生成失败',
        'report.preview': '预览',
        'report.hidePreview': '收起预览',
        'report.copy': '复制',
        'report.download': '下载 .md',
        'report.copied': '已复制',
        'report.window': '最近 {n} 小时',
        'report.note': '把这段时间压成一页，可直接贴进周报或交接群',
        'report.shareHtml': '分享 HTML',
        'section.weekly': '本周小结',
        'weekly.loading': '生成中…',
        'weekly.failed': '生成失败',
        'weekly.preview': '预览',
        'weekly.hidePreview': '收起预览',
        'weekly.copy': '复制',
        'weekly.download': '下载 .md',
        'weekly.copied': '已复制',
        'weekly.window': '最近 7 天',
        'weekly.shareHtml': '分享 HTML',
        'weekly.note': '纯本地：最近 7 天放行了多少、什么卡最久，一页可直接贴周报',
        'section.audit': '审计',
        'audit.on': '记录中',
        'audit.off': '未开启',
        'audit.enable': '开始记录',
        'audit.disable': '停止记录',
        'audit.export': '导出',
        'audit.verify': '校验',
        'audit.ok': '链完整 · {n} 条',
        'audit.broken': '校验失败 · 第 {n} 条（{why}）',
        'audit.count': '{n} 条',
        'audit.note': '本地 JSONL · 默认关闭 · 每条带前一条哈希',
        'audit.failed': '读取失败',
        'section.history': '作业历史',
        'history.loading': '读取已收口作业…',
        'history.empty': '最近 24 小时没有已收口的作业',
        'history.failed': '读取失败',
        'history.note': '来自持久化日志 · 最近 24 小时 · 已扫描 {n} 个会话',
        'history.total': '共 {n} 条',
        'section.closed': '已收场',
        'closed.empty': '没有带目标的已关闭会话',
        'closed.loading': '读取已关闭会话…',
        'closed.failed': '读取失败',
        'closed.note': '只读复算持久化日志，不会唤醒会话',
        'act.reopen': '重新打开',
        'cap.history': '历史',
        'section.recent': '最近处置',
        'recent.note': '本次运行内 · 只记你点过的动作',
        'verb.pause': '暂停',
        'verb.resume': '继续',
        'verb.complete': '完成',
        'verb.kill': '终止',
        'verb.run': '立即执行',
        'density.compact': '紧凑',
        'density.comfortable': '舒适',
        'act.density': '切换信息密度',
        'empty.flights.title': '塔台安静',
        'empty.attention': '没有需要你判断的事。',
        'empty.jobs': '没有正在跑的后台作业。',
        'empty.schedules': '没有定时任务。',
        'empty.flights.copyHint': '复制这句话发给 agent',
        'empty.flights.foot': '复制后粘到输入框发送即可',
        'empty.flights.p1': '给这件事建一个目标，然后按目标继续推进；卡住时告诉我为什么',
        'empty.flights.p2': '用后台作业跑一个耗时命令（比如全量构建或测试），跑起来我要能在这里看到它',
        'empty.flights.p3': '每天上午 9 点提醒我一次这件事的进度',
        'scope.all': '全机',
        'scope.mine': '本会话',
        'sort.attention': '待处置优先',
        'sort.recent': '最近活动',
        'sort.name': '名称',
        'sort.onlyAttention': '只看待处置',
        'search.placeholder': '搜索工作区 / 目标',
        'search.clear': '清空',
        'search.none': '没有匹配的会话，清空搜索框即可复原',
        'flight.silent': '静默 {m} 分钟',
        'flight.stalled': '可能卡住',
        'flight.outputs': '{n} 个产出',
        'outputs.hint': '点文件名复制路径',
        'outputs.copied': '已复制路径',
        'outputs.kind.write': '写入',
        'outputs.kind.edit': '编辑',
        'outputs.kind.patch': '补丁',
        'outputs.kind.present': '交付',
        'batch.pause': '全部暂停',
        'batch.resume': '全部继续',
        'batch.confirm.pause': '再点一次：暂停全部',
        'batch.confirm.resume': '再点一次：继续全部',
        'batch.done': '已处置 {ok} 个',
        'batch.partial': '成功 {ok} · 失败 {fail}',
        'batch.none': '没有可批量处置的目标',
        'act.sound': '提示音',
        'sound.on': '提示音已开',
        'sound.off': '提示音已关',
        'sound.test': '试听',
        'report.delta': '较上次：在飞 {live} · 待处置 {attention}',
        'report.deltaSame': '与上次一致',
        'report.first': '首次报告，暂无对比',
        'chip.current': '当前',
        'act.snooze': '稍后',
        'act.snoozeHint': '30 分钟内不再提示（只存在本机）',
        'snooze.note': '已稍后 {n}',
        'job.log': '日志',
        'job.takeover': '接手',
        'job.takeoverHint': '把一句查因/复跑指令直接发回这个会话，不用切过去',
        'job.takeoverPrompt': '刚才那条后台作业失败了：{label}。先用它的日志确认失败原因，再判断是重跑还是换做法；需要我做什么直接说。',
        'job.logEmpty': '（这段没有输出）',
        'job.logLeft': '仅显示最后 {n}',
        'job.logLossy': '更早的输出已被丢弃',
        'act.collapse': '收起',
        'act.expand': '展开',
        'empty.flights.hint': '点一下复制',
        'empty.flights.t1': '给这件事建一个目标',
        'empty.flights.t2': '跑一个耗时命令',
        'empty.flights.t3': '每天 9 点提醒我',
        'flights.hint.goal': '还没有目标：对 agent 说「给这件事建一个目标」，就能在这里看到轮次并随时暂停。',
        'flight.turns': '第 {n} 轮',
        'flight.age': '已运行 {when}',
        'flight.failedJobs': '{n} 个失败',
        'crash.title': '面板渲染失败',
        'crash.body': '塔台自己出错了，宿主其它功能不受影响。请把下面这行发给开发者，或先重启一次。',
        'crash.retry': '重试',
        'phase.active': '执行中',
        'phase.paused': '已暂停',
        'phase.blocked': '受阻',
        'phase.complete': '已完成',
        'flight.noGoal': '无目标 · 自由航行',
        'flight.rounds': '第 {n}/{max} 轮',
        'flight.running': '正在跑',
        'flight.idle': '等待输入',
        'flight.jobs': '{n} 个后台作业',
        'flight.subagent': '子代理',
        'flight.noGoalChip': '无目标',
        'act.newGoal': '建目标',
        'act.newGoalHint': '想让它继续做什么',
        'act.newGoalCreate': '创建',
        'act.copyGoalPrompt': '复制建目标指令',
        'act.cancel': '取消',
        'act.confirmComplete': '确认完成？',
        'act.confirmKill': '确认终止？',
        'hint.keys': '↑↓ 或 j/k 选择 · Enter 打开',
        'act.notify': '通知',
        'act.notifyOn': '通知已开',
        'notify.unsupported': '当前环境不支持系统通知',
        'notify.blocked': '通知权限被拒绝（可在浏览器站点设置里改）',
        'notify.enableTitle': '塔台已开始值守',
        'notify.enableBody': '目标受阻或作业失败时，我会在这里提醒你。',
        'notify.title': '塔台 · {what}',
        'notify.body': '{where}：{detail}',
        'hint.copied': '已复制',
        'act.open': '打开会话',
        'act.pause': '暂停',
        'act.resume': '继续',
        'act.complete': '完成',
        'act.kill': '终止',
        'act.runNow': '立即执行',
        'act.working': '处理中…',
        'act.takeover': '接手',
        'act.takeoverHint': '从塔台直接给这个会话发一句指令，不用切过去',
        'handoff.send': '发送',
        'handoff.sending': '发送中…',
        'handoff.hint': '作为你的消息发出 · Enter 发送，Esc 取消',
        'cap.prompt': '发指令',
        'job.running': '运行中',
        'job.stopping': '终止中',
        'job.failed': '失败',
        'job.completed': '已完成',
        'job.killed': '已终止',
        'sched.active': '已排程',
        'sched.paused': '已暂停',
        'sched.next': '{when}执行',
        'sched.target.new': '新会话',
        'sched.target.session': '投递到会话',
        // 0.12.16 降噪 + 首次上手 + 值班自检
        'act.ignore': '忽略本次',
        'act.ignoreHint': '先收起这一条；它消失后再出现会重新提醒（只存在本机）',
        'act.mute': '静音 1 小时',
        'act.muteHint': '1 小时内不再提示这个会话的待处置，也不弹通知（只存在本机）',
        'snooze.hidden': '已收起 {n} · 恢复',
        'snooze.hiddenHint': '被稍后、忽略或静音的条目；点一下全部恢复显示',
        'attention.more': '同一会话还有 {n} 条',
        'attention.less': '收起',
        'onboard.title': '三步看懂塔台（约 1 分钟）',
        'onboard.dismiss': '不再提示',
        'onboard.step1': '让一个会话跑一条会失败的后台命令',
        'onboard.step2': '失败出现在「需要你」，点 [接手] 发回一句',
        'onboard.step3': '点「值守报告」生成可交接的一页',
        'onboard.try': '试一次',
        'onboard.trying': '发送中…',
        'onboard.copy': '复制指令',
        'onboard.copied': '已复制',
        'onboard.sent': '已发给「{name}」，几秒后看「需要你」',
        'onboard.tryHint': '给会话「{name}」发一条指令：跑一条会失败的后台命令，然后停下',
        'onboard.noSession': '先在左侧打开或新建一个会话，再回来点「试一次」',
        'onboard.noPrompt': '当前宿主不支持从面板发指令，可以先复制指令粘到会话里',
        'onboard.trialPrompt': "请调用 bash 工具在后台（run_in_background: true）运行一条会失败的命令：sh -c 'sleep 3; echo tower-trial >&2; exit 1'。提交后只回复「已提交」，不要做别的。",
        'section.selfcheck': '值班自检',
        'selfcheck.ok': '一切就绪',
        'selfcheck.issues': '{n} 项要留意',
        'selfcheck.caps': '宿主接口',
        'selfcheck.capsOk': '{ok}/{total} 项可用',
        'selfcheck.capsMissing': '缺：{names}',
        'selfcheck.noCaps': '还没拿到',
        'selfcheck.stream': '事件流',
        'selfcheck.streamOk': '最近事件 {when}前',
        'selfcheck.streamNone': '还没收到宿主事件（「在等你回答」靠它推断）',
        'selfcheck.audit': '审计',
        'selfcheck.auditOn': '记录中 · {n} 条',
        'selfcheck.auditOff': '未开启（可选）',
        'selfcheck.notify': '系统通知',
        'selfcheck.notifyOn': '已开',
        'selfcheck.notifyOff': '未开（点顶部「通知」开启）',
        'selfcheck.notifyBlocked': '权限被拒绝（在浏览器站点设置里改）',
        'selfcheck.notifyUnsupported': '当前环境不支持',
        'selfcheck.sound': '提示音',
        'selfcheck.soundOn': '已开（紧急三连音 / 等待双音）',
        'selfcheck.soundOff': '已关',
        'selfcheck.policy': '策略',
        'selfcheck.policyOk': '无警告',
        'selfcheck.policyWarn': '有 {n} 条警告',
        'selfcheck.poll': '取数',
        'selfcheck.pollOk': '上次 {time} · 正常',
        'selfcheck.pollErr': '上次失败：{err}',
        'selfcheck.note': '只看本机状态 · 不发外网请求 · 有异常先看这里',
        'time.ago': '{d}前',
        'flight.unnamed': '未命名工作区',
        'flights.groupCount': '{n} 个',
        'list.sep': '、',
        'punct.colon': '：',
        'foot.note': '本机只读快照 · 动作只在你点击后生效',
        'foot.at': '更新于 {time}',
        'err.title': '取数失败',
        'err.hint': '宿主侧 /dsh-tower/api 不可达，面板会在下一轮重试。',
      },
      en: {
        title: 'Tower',
        'guide.desc': 'Goals, background jobs and schedules for every live agent: who is flying, who waits for you, and what you clear',
        'entry.label': 'Open Tower',
        'head.sub': 'Fleet watch',
        'head.auto': 'auto refresh',
        'head.refresh': 'Refresh',
        'strip.live': 'Live',
        'strip.running': 'Running',
        'strip.urgent': 'For you',
        'strip.jobs': 'Jobs',
        'strip.schedules': 'Scheduled',
        'section.attention': 'Needs you',
        'section.flights': 'Flights',
        'section.jobs': 'Background jobs',
        'section.schedules': 'Schedules',
        'caps.degraded': '{n} unavailable',
        'caps.policyWarn': 'policy warning',
        'caps.hint': 'These sections show empty because the host does not provide the service — not because nothing is running.',
        'caps.unavailable': '{name} unavailable',
        'caps.ok': 'host services ok',
        'cap.agents': 'Agent',
        'cap.goals': 'Goals',
        'cap.jobs': 'Jobs',
        'cap.log': 'Job log',
        'cap.schedule': 'Schedules',
        'cap.sessions': 'Sessions',
        'policy.line': 'policy: idle {idle}m · history {hours}h · auto-pause {auto}',
        'policy.autoOn': 'on (after {n}m)',
        'policy.autoOff': 'off',
        'policy.path': 'policy file (optional, hot-reloaded): $DSH_HOME/.dsh/tower/policy.json',
        'section.report': 'Shift report',
        'report.loading': 'generating…',
        'report.failed': 'generation failed',
        'report.preview': 'Preview',
        'report.hidePreview': 'Hide preview',
        'report.copy': 'Copy',
        'report.download': 'Download .md',
        'report.copied': 'copied',
        'report.window': 'last {n}h',
        'report.note': 'one page you can paste into a weekly report or handoff',
        'report.shareHtml': 'Share HTML',
        'section.weekly': 'This week',
        'weekly.loading': 'generating…',
        'weekly.failed': 'generation failed',
        'weekly.preview': 'Preview',
        'weekly.hidePreview': 'Hide preview',
        'weekly.copy': 'Copy',
        'weekly.download': 'Download .md',
        'weekly.copied': 'copied',
        'weekly.window': 'last 7 days',
        'weekly.shareHtml': 'Share HTML',
        'weekly.note': 'Purely local: what shipped and what dragged over the last 7 days — one page for your weekly update',
        'section.audit': 'Audit',
        'audit.on': 'recording',
        'audit.off': 'off',
        'audit.enable': 'Start recording',
        'audit.disable': 'Stop recording',
        'audit.export': 'Export',
        'audit.verify': 'Verify',
        'audit.ok': 'chain intact · {n} records',
        'audit.broken': 'verification failed · record {n} ({why})',
        'audit.count': '{n} records',
        'audit.note': 'local JSONL · off by default · each record carries the previous hash',
        'audit.failed': 'read failed',
        'section.history': 'Job history',
        'history.loading': 'reading settled jobs…',
        'history.empty': 'no settled job in the last 24h',
        'history.failed': 'read failed',
        'history.note': 'from the persisted log · last 24h · {n} sessions scanned',
        'history.total': '{n} total',
        'section.closed': 'Closed',
        'closed.empty': 'no closed session had a goal',
        'closed.loading': 'reading closed sessions…',
        'closed.failed': 'read failed',
        'closed.note': 'read-only replay of the persisted log; the session is not woken',
        'act.reopen': 'Reopen',
        'cap.history': 'History',
        'section.recent': 'Recent actions',
        'recent.note': 'this run only · what you clicked',
        'verb.pause': 'Pause',
        'verb.resume': 'Resume',
        'verb.complete': 'Complete',
        'verb.kill': 'Kill',
        'verb.run': 'Run now',
        'density.compact': 'Compact',
        'density.comfortable': 'Comfortable',
        'act.density': 'Toggle density',
        'empty.flights.title': 'Tower is quiet',
        'empty.attention': 'Nothing needs your judgement.',
        'empty.jobs': 'No background job is running.',
        'empty.schedules': 'No scheduled task.',
        'empty.flights.copyHint': 'Copy this line and send it to the agent',
        'empty.flights.foot': 'Paste it into the composer and send',
        'empty.flights.p1': 'Create a goal for this task, then keep working toward it; when you are stuck, tell me why',
        'empty.flights.p2': 'Run a long command as a background job (a full build or the test suite); I want to watch it here',
        'empty.flights.p3': 'Remind me of the progress of this task every day at 9am',
        'scope.all': 'Fleet',
        'scope.mine': 'This session',
        'sort.attention': 'Needs you first',
        'sort.recent': 'Recent',
        'sort.name': 'Name',
        'sort.onlyAttention': 'Needs you only',
        'search.placeholder': 'Search workspace / goal',
        'search.clear': 'Clear',
        'search.none': 'No matching session — clear the search to restore',
        'flight.silent': 'quiet {m}m',
        'flight.stalled': 'may be stuck',
        'flight.outputs': '{n} output(s)',
        'outputs.hint': 'click a file name to copy its path',
        'outputs.copied': 'path copied',
        'outputs.kind.write': 'written',
        'outputs.kind.edit': 'edited',
        'outputs.kind.patch': 'patched',
        'outputs.kind.present': 'delivered',
        'batch.pause': 'Pause all',
        'batch.resume': 'Resume all',
        'batch.confirm.pause': 'Click again: pause all',
        'batch.confirm.resume': 'Click again: resume all',
        'batch.done': '{ok} handled',
        'batch.partial': '{ok} ok · {fail} failed',
        'batch.none': 'No goals to batch-handle',
        'act.sound': 'Sound',
        'sound.on': 'Sound on',
        'sound.off': 'Sound off',
        'sound.test': 'Test',
        'report.delta': 'vs last: live {live} · needs you {attention}',
        'report.deltaSame': 'Same as last time',
        'report.first': 'First report — no baseline yet',
        'chip.current': 'current',
        'act.snooze': 'Later',
        'act.snoozeHint': 'Hide for 30 minutes (stored on this machine only)',
        'snooze.note': '{n} snoozed',
        'job.log': 'Log',
        'job.takeover': 'Take over',
        'job.takeoverHint': 'Send a diagnose/rerun instruction back to this session without switching',
        'job.takeoverPrompt': 'That background job just failed: {label}. Read its log first to pin down why, then decide between rerunning and changing approach; tell me what you need.',
        'job.logEmpty': '(no output in this range)',
        'job.logLeft': 'last {n} only',
        'job.logLossy': 'earlier output dropped',
        'act.collapse': 'Collapse',
        'act.expand': 'Expand',
        'empty.flights.hint': 'tap to copy',
        'empty.flights.t1': 'create a goal',
        'empty.flights.t2': 'run a long command',
        'empty.flights.t3': 'remind me at 9am',
        'flights.hint.goal': 'No goal yet: tell the agent “create a goal for this” to see rounds here and pause anytime.',
        'flight.turns': 'turn {n}',
        'flight.age': 'up {when}',
        'flight.failedJobs': '{n} failed',
        'crash.title': 'Panel failed to render',
        'crash.body': 'Tower crashed on its own; the rest of the host is unaffected. Send the line below to the author, or restart once.',
        'crash.retry': 'Retry',
        'phase.active': 'Active',
        'phase.paused': 'Paused',
        'phase.blocked': 'Blocked',
        'phase.complete': 'Complete',
        'flight.noGoal': 'No goal · free flight',
        'flight.rounds': 'Round {n}/{max}',
        'flight.running': 'Running',
        'flight.idle': 'Idle',
        'flight.jobs': '{n} job(s)',
        'flight.subagent': 'Subagent',
        'flight.noGoalChip': 'no goal',
        'act.newGoal': 'New goal',
        'act.newGoalHint': 'What should it keep doing?',
        'act.newGoalCreate': 'Create',
        'act.copyGoalPrompt': 'Copy goal prompt',
        'act.cancel': 'Cancel',
        'act.confirmComplete': 'Confirm done?',
        'act.confirmKill': 'Confirm kill?',
        'hint.keys': '↑↓ or j/k to move · Enter to open',
        'act.notify': 'Notify',
        'act.notifyOn': 'Notify on',
        'notify.unsupported': 'System notifications are unavailable here',
        'notify.blocked': 'Notification permission denied (change it in site settings)',
        'notify.enableTitle': 'Tower is on watch',
        'notify.enableBody': 'I will ping you here when a goal is blocked or a job fails.',
        'notify.title': 'Tower · {what}',
        'notify.body': '{where}: {detail}',
        'hint.copied': 'copied',
        'act.open': 'Open session',
        'act.pause': 'Pause',
        'act.resume': 'Resume',
        'act.complete': 'Complete',
        'act.kill': 'Kill',
        'act.runNow': 'Run now',
        'act.working': 'Working…',
        'act.takeover': 'Take over',
        'act.takeoverHint': 'Send this session an instruction straight from Tower',
        'handoff.send': 'Send',
        'handoff.sending': 'Sending…',
        'handoff.hint': 'Sent as your message · Enter to send, Esc to cancel',
        'cap.prompt': 'Send prompt',
        'job.running': 'Running',
        'job.stopping': 'Stopping',
        'job.failed': 'Failed',
        'job.completed': 'Completed',
        'job.killed': 'Killed',
        'sched.active': 'Scheduled',
        'sched.paused': 'Paused',
        'sched.next': 'runs {when}',
        'sched.target.new': 'new session',
        'sched.target.session': 'this session',
        // 0.12.16 noise control + onboarding + self-check
        'act.ignore': 'Ignore',
        'act.ignoreHint': 'Hide this one; it comes back if it disappears and reappears (this machine only)',
        'act.mute': 'Mute 1h',
        'act.muteHint': 'No alerts or notifications for this session for 1 hour (this machine only)',
        'snooze.hidden': '{n} hidden · restore',
        'snooze.hiddenHint': 'Snoozed, ignored or muted items; click to show them all again',
        'attention.more': '{n} more from this session',
        'attention.less': 'Collapse',
        'onboard.title': 'Tower in 3 steps (about a minute)',
        'onboard.dismiss': 'Do not show again',
        'onboard.step1': 'Have a session run a background command that fails',
        'onboard.step2': 'The failure shows up in "Needs you": press "Take over" and send',
        'onboard.step3': 'Open "Shift report" for a one-page handoff',
        'onboard.try': 'Try it',
        'onboard.trying': 'Sending…',
        'onboard.copy': 'Copy prompt',
        'onboard.copied': 'Copied',
        'onboard.sent': 'Sent to "{name}" — watch "Needs you" in a few seconds',
        'onboard.tryHint': 'Sends session "{name}" a prompt: run a background command that fails, then stop',
        'onboard.noSession': 'Open or start a session on the left, then come back and press "Try it"',
        'onboard.noPrompt': 'This host cannot send prompts from the panel; copy the prompt into a session instead',
        'onboard.trialPrompt': "Call the bash tool in the background (run_in_background: true) to run a command that fails: sh -c 'sleep 3; echo tower-trial >&2; exit 1'. Then reply only \"submitted\" and do nothing else.",
        'section.selfcheck': 'Watchdog check',
        'selfcheck.ok': 'all good',
        'selfcheck.issues': '{n} to note',
        'selfcheck.caps': 'Host APIs',
        'selfcheck.capsOk': '{ok}/{total} available',
        'selfcheck.capsMissing': 'missing: {names}',
        'selfcheck.noCaps': 'not received yet',
        'selfcheck.stream': 'Event stream',
        'selfcheck.streamOk': 'last event {when} ago',
        'selfcheck.streamNone': 'no host events yet (question detection relies on it)',
        'selfcheck.audit': 'Audit',
        'selfcheck.auditOn': 'recording · {n} entries',
        'selfcheck.auditOff': 'off (optional)',
        'selfcheck.notify': 'System notifications',
        'selfcheck.notifyOn': 'on',
        'selfcheck.notifyOff': 'off (use "Notify" at the top)',
        'selfcheck.notifyBlocked': 'permission denied (change it in the browser site settings)',
        'selfcheck.notifyUnsupported': 'not supported here',
        'selfcheck.sound': 'Sound',
        'selfcheck.soundOn': 'on (urgent triple / waiting double)',
        'selfcheck.soundOff': 'off',
        'selfcheck.policy': 'Policy',
        'selfcheck.policyOk': 'no warnings',
        'selfcheck.policyWarn': '{n} warning(s)',
        'selfcheck.poll': 'Polling',
        'selfcheck.pollOk': 'last {time} · ok',
        'selfcheck.pollErr': 'last failed: {err}',
        'selfcheck.note': 'Local state only · no outbound requests · look here first when something seems off',
        'time.ago': '{d} ago',
        'flight.unnamed': 'Unnamed workspace',
        'flights.groupCount': '{n}',
        'list.sep': ', ',
        'punct.colon': ': ',
        'foot.note': 'Local read-only snapshot · actions apply only when you click',
        'foot.at': 'updated {time}',
        'err.title': 'Snapshot unavailable',
        'err.hint': 'The host route /dsh-tower/api is unreachable; the panel retries next round.',
      },
    }

    function interpolate(text, vars) {
      if (!vars) return text
      return String(text).replace(/\{(\w+)\}/g, (whole, key) => (key in vars ? String(vars[key]) : whole))
    }

    function makeT(locale) {
      const table = DICT[locale] || DICT.zh
      const fallback = DICT.zh
      return function t(key, vars) {
        const raw = key in table ? table[key] : key in fallback ? fallback[key] : key
        return interpolate(raw, vars)
      }
    }
    // #endregion

    // #region services
    /** 未 inject 的服务属性访问会抛；统一走 ctx.get。 */
    function getService(ctx, name) {
      try {
        if (typeof ctx.get === 'function') return ctx.get(name) ?? null
        return ctx[name] ?? null
      } catch {
        return null
      }
    }

    function detectLocale(ctx) {
      const locale = getService(ctx, 'locale')
      let id = ''
      try {
        const snapshot = typeof locale?.getLocale === 'function' ? locale.getLocale() : null
        if (typeof snapshot === 'string') id = snapshot
        else if (snapshot) id = String(snapshot.id || snapshot.locale || snapshot.language || '')
      } catch {
        id = ''
      }
      if (id.length === 0) {
        try {
          id = window.navigator.language || ''
        } catch {
          id = ''
        }
      }
      return /^en/i.test(id) ? 'en' : 'zh'
    }
    // #endregion

    // #region format
    function pad2(value) {
      return value < 10 ? '0' + value : String(value)
    }

    function formatClock(ms) {
      const date = new Date(ms)
      return pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds())
    }

    function formatElapsed(from, to) {
      const seconds = Math.max(0, Math.round((to - from) / 1000))
      if (seconds < 60) return seconds + 's'
      const minutes = Math.floor(seconds / 60)
      if (minutes < 60) return minutes + 'm' + (seconds % 60 ? pad2(seconds % 60) + 's' : '')
      const hours = Math.floor(minutes / 60)
      return hours + 'h' + (minutes % 60 ? pad2(minutes % 60) + 'm' : '')
    }

    function formatAhead(iso, now, t) {
      const at = Date.parse(iso)
      if (!Number.isFinite(at)) return '—'
      if (at <= now) return t('sched.next', { when: '0s' })
      return t('sched.next', { when: formatElapsed(now, at) })
    }

    function flightMetaParts(flight, now, t) {
      const parts = []
      if (flight.agentPreset) parts.push(String(flight.agentPreset))
      if (flight.turn > 0) parts.push(t('flight.turns', { n: flight.turn }))
      if (flight.createdAt) parts.push(t('flight.age', { when: formatElapsed(flight.createdAt, now) }))
      return parts
    }

    function formatBytes(bytes) {
      const value = Number(bytes) || 0
      if (value < 1024) return value + 'B'
      if (value < 1024 * 1024) return (value / 1024).toFixed(1) + 'KB'
      return (value / (1024 * 1024)).toFixed(1) + 'MB'
    }
    // #endregion

    // #region design tokens
    /**
     * 宿主主题令牌（已通过 Theme.listTokens 核实存在）。
     * 全部带兜底：令牌缺失时退回 currentColor 混色，面板不会变成无边框白块。
     */
    const T = {
      surface: 'var(--dsw-alias-bg-layer-1, color-mix(in srgb, currentColor 4%, transparent))',
      surface2: 'var(--dsw-alias-bg-layer-2, color-mix(in srgb, currentColor 7%, transparent))',
      border: 'var(--dsw-alias-border-l1, color-mix(in srgb, currentColor 12%, transparent))',
      borderStrong: 'var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 20%, transparent))',
      text: 'var(--dsw-alias-label-primary, currentColor)',
      text2: 'var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 66%, transparent))',
      muted: 'color-mix(in srgb, currentColor 50%, transparent)',
      faint: 'color-mix(in srgb, currentColor 38%, transparent)',
      brand: 'var(--dsw-alias-brand-primary, #4d6bfe)',
      ok: 'var(--dsw-alias-state-success-primary, #22a06b)',
      warn: 'var(--dsw-alias-state-warn-primary, #d98a17)',
      bad: 'var(--dsw-alias-state-error-primary, #dc4a3d)',
      idle: 'var(--dsw-alias-state-idle-primary, #8a8f98)',
      sidebar: 'var(--dsw-specific-sidebar-fill, transparent)',
      mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    }

    /** 语义色：目标阶段 / 作业状态 / 待处置级别，全部走同一套。 */
    function phaseColor(phase) {
      if (phase === 'active') return T.ok
      if (phase === 'paused') return T.warn
      if (phase === 'blocked') return T.bad
      return T.idle
    }

    function jobColor(status) {
      if (status === 'running') return T.ok
      if (status === 'stopping') return T.warn
      if (status === 'failed') return T.bad
      if (status === 'killed') return T.idle
      return T.text2
    }

    function jobStatusLabel(t, status) {
      const known = { running: 1, stopping: 1, failed: 1, completed: 1, killed: 1 }
      return known[status] ? t('job.' + status) : status || '—'
    }

    /**
     * 组件内样式。全部带 .twr- 前缀，避免污染宿主；
     * 悬停/焦点/动效只能用伪类实现，因此必须走真实的 style 标签而不是 inline style。
     */
    const CSS = `
.twr-root, .twr-root * { box-sizing: border-box; }
.twr-root:focus-visible { outline: 2px solid ${T.brand}; outline-offset: -2px; border-radius: 8px; }
.twr-root ::-webkit-scrollbar { width: 8px; height: 8px; }
.twr-root ::-webkit-scrollbar-thumb { background: color-mix(in srgb, currentColor 18%, transparent); border-radius: 999px; border: 2px solid transparent; background-clip: padding-box; }
.twr-root ::-webkit-scrollbar-thumb:hover { background: color-mix(in srgb, currentColor 28%, transparent); background-clip: padding-box; }
.twr-root ::-webkit-scrollbar-track { background: transparent; }

.twr-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 22px; padding: 0 8px;
  border: 1px solid ${T.border}; border-radius: 6px; background: transparent; color: ${T.text2}; font: inherit; font-size: 11px;
  line-height: 1; cursor: pointer; white-space: nowrap; transition: background .12s ease, border-color .12s ease, color .12s ease, transform .06s ease; }
.twr-btn:hover { background: ${T.surface2}; border-color: ${T.borderStrong}; color: ${T.text}; }
.twr-btn:active { transform: scale(.97); }
.twr-btn:focus-visible { outline: 2px solid ${T.brand}; outline-offset: 1px; }
.twr-btn[disabled] { opacity: .45; cursor: default; transform: none; }
.twr-btn--ghost { border-color: transparent; color: ${T.text2}; }
.twr-btn--ghost:hover { border-color: transparent; background: ${T.surface2}; }
.twr-btn--accent { color: ${T.ok}; border-color: color-mix(in srgb, ${T.ok} 45%, transparent); background: color-mix(in srgb, ${T.ok} 9%, transparent); }
.twr-btn--accent:hover { background: color-mix(in srgb, ${T.ok} 16%, transparent); color: ${T.ok}; border-color: color-mix(in srgb, ${T.ok} 65%, transparent); }
.twr-btn--danger { color: ${T.bad}; border-color: color-mix(in srgb, ${T.bad} 40%, transparent); }
.twr-btn--danger:hover { background: color-mix(in srgb, ${T.bad} 12%, transparent); color: ${T.bad}; border-color: color-mix(in srgb, ${T.bad} 60%, transparent); }

.twr-icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0;
  border: 0; border-radius: 6px; background: transparent; color: ${T.muted}; cursor: pointer;
  transition: background .12s ease, color .12s ease, transform .3s ease; }
.twr-icon-btn:hover { background: ${T.surface2}; color: ${T.text}; }
.twr-icon-btn:focus-visible { outline: 2px solid ${T.brand}; outline-offset: 1px; }
.twr-icon-btn[data-spin="1"] { transform: rotate(360deg); }

.twr-card { border: 1px solid ${T.border}; border-radius: 10px; background: ${T.surface}; padding: 9px 10px;
  display: flex; flex-direction: column; gap: 7px; min-width: 0;
  transition: border-color .12s ease, background .12s ease, box-shadow .16s ease; }
.twr-card:hover { border-color: ${T.borderStrong}; box-shadow: 0 1px 2px color-mix(in srgb, currentColor 6%, transparent); }

.twr-dot { position: relative; display: inline-block; width: 7px; height: 7px; border-radius: 999px; flex: 0 0 auto; }
.twr-dot--live { box-shadow: 0 0 0 3px color-mix(in srgb, ${T.ok} 16%, transparent); }
.twr-dot--live::after { content: ""; position: absolute; inset: -1px; border-radius: 999px; border: 1px solid currentColor;
  opacity: .6; animation: twr-pulse 2s cubic-bezier(.2,.6,.4,1) infinite; }
@keyframes twr-pulse { 0% { transform: scale(.9); opacity: .55; } 70% { transform: scale(2.2); opacity: 0; } 100% { transform: scale(2.2); opacity: 0; } }

.twr-chip { display: inline-flex; align-items: center; gap: 3px; padding: 1px 6px; border-radius: 999px;
  border: 1px solid; font-size: 10px; line-height: 15px; white-space: nowrap; flex: 0 0 auto; }

.twr-viewbar { display: flex; gap: 4px; align-items: center; margin: 2px 0 6px; flex-wrap: wrap; }
.twr-viewbar > button { border: 0; background: transparent; color: ${T.text2}; font: inherit; font-size: 10px;
  padding: 2px 6px; border-radius: 5px; cursor: pointer; }
.twr-viewbar > button:hover { background: ${T.surface2}; color: ${T.text}; }
.twr-viewbar > button[data-on="1"] { background: ${T.surface2}; color: ${T.text}; font-weight: 600; }
.twr-search { position: relative; display: flex; align-items: center; margin: 2px 0 4px; }
.twr-search input { width: 100%; height: 24px; padding: 0 22px 0 8px; border: 1px solid ${T.border}; border-radius: 7px;
  background: ${T.surface}; color: ${T.text}; font: inherit; font-size: 11px; outline: none; }
.twr-search input:focus { border-color: ${T.brand}; }
.twr-search input::-webkit-search-cancel-button { display: none; }
.twr-search__clear { position: absolute; right: 4px; width: 18px; height: 18px; border: 0; border-radius: 5px;
  background: transparent; color: ${T.muted}; font-size: 13px; line-height: 1; cursor: pointer; }
.twr-search__clear:hover { background: ${T.surface2}; color: ${T.text}; }
.twr-batch { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin: 0 0 6px; }
.twr-batch > button { border: 1px solid ${T.border}; background: ${T.surface}; color: ${T.text2}; font: inherit;
  font-size: 10px; padding: 2px 7px; border-radius: 6px; cursor: pointer; }
.twr-batch > button:hover { border-color: ${T.borderStrong}; color: ${T.text}; }
.twr-batch > button[data-on="1"] { border-color: ${T.warn}; color: ${T.warn}; background: transparent; font-weight: 600; }
.twr-batch > button[disabled] { opacity: .5; cursor: default; }
.twr-batch__note { font-size: 10px; color: ${T.text2}; }
.twr-outputs { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.twr-outputs__toggle { display: flex; align-items: center; gap: 4px; width: 100%; border: 0; background: transparent;
  color: ${T.text2}; font: inherit; font-size: 10px; padding: 1px 0; cursor: pointer; text-align: left; min-width: 0; }
.twr-outputs__toggle:hover { color: ${T.text}; }
.twr-outputs__chev { color: ${T.faint}; flex: 0 0 auto; }
.twr-outputs__count { font-weight: 600; flex: 0 0 auto; }
.twr-outputs__last { color: ${T.muted}; min-width: 0; }
.twr-outputs__ago { color: ${T.faint}; margin-left: auto; flex: 0 0 auto; }
.twr-outputs__list { display: flex; flex-direction: column; gap: 2px; padding: 2px 0 0 9px;
  border-left: 2px solid ${T.border}; }
.twr-outputs__item { display: flex; align-items: center; gap: 5px; width: 100%; border: 0; background: transparent;
  color: ${T.text}; font: inherit; font-size: 10.5px; padding: 1px 2px; border-radius: 5px; cursor: pointer; text-align: left; min-width: 0; }
.twr-outputs__item:hover { background: ${T.surface2}; }
.twr-outputs__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.twr-outputs__kind { flex: 0 0 auto; font-size: 9px; padding: 0 4px; border-radius: 999px; border: 1px solid ${T.border}; color: ${T.muted}; }
.twr-outputs__kind--present { color: ${T.ok}; border-color: color-mix(in srgb, ${T.ok} 45%, transparent); }
.twr-outputs__times { flex: 0 0 auto; color: ${T.faint}; font-size: 9px; }
.twr-outputs__copied { flex: 0 0 auto; color: ${T.ok}; font-size: 9px; }
.twr-more { align-self: flex-start; height: 18px; padding: 0 6px; font-size: 10px; }
.twr-handoff { display: flex; flex-direction: column; gap: 5px; margin-top: 2px; }
.twr-handoff__box { width: 100%; box-sizing: border-box; resize: vertical; min-height: 44px; font: inherit; font-size: 11px;
  line-height: 1.55; padding: 6px 8px; border-radius: 6px; border: 1px solid ${T.border}; background: ${T.surface};
  color: ${T.text}; outline: none; }
.twr-handoff__box:focus { border-color: color-mix(in srgb, ${T.brand} 55%, ${T.border}); }
.twr-handoff__row { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.twr-handoff__hint { font-size: 9.5px; color: ${T.faint}; }
.twr-group { display: flex; align-items: center; gap: 6px; width: 100%; border: 0; background: transparent;
  color: ${T.text2}; font: inherit; font-size: 10.5px; padding: 5px 2px 3px; cursor: pointer; text-align: left; }
.twr-group:hover { color: ${T.text}; }
.twr-group__name { font-weight: 600; }
.twr-group__meta { color: ${T.faint}; }
.twr-group__urgent { background: ${T.bad}; color: #fff; border-radius: 999px; padding: 0 5px; font-size: 9px; }
.twr-group__chev { margin-left: auto; color: ${T.faint}; }
.twr-scope { display: inline-flex; gap: 2px; padding: 2px; border-radius: 7px; background: ${T.surface2};
  border: 1px solid ${T.border}; }
.twr-scope > button { border: 0; background: transparent; color: ${T.text2}; font: inherit; font-size: 10.5px;
  padding: 2px 8px; border-radius: 5px; cursor: pointer; transition: background .12s ease, color .12s ease; }
.twr-scope > button:hover { color: ${T.text}; }
.twr-scope > button[data-on="1"] { background: ${T.surface}; color: ${T.text}; box-shadow: 0 1px 2px color-mix(in srgb, currentColor 14%, transparent); }
.twr-scope > button:focus-visible { outline: 2px solid ${T.brand}; outline-offset: 0; }

.twr-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 8px; align-items: start; }
.twr-mini { height: 18px; padding: 0 6px; font-size: 10px; }
.twr-root[data-density="compact"] .twr-section { padding: 7px 10px 0; gap: 5px; }
.twr-root[data-density="compact"] .twr-card { padding: 6px 8px; gap: 4px; }
.twr-root[data-density="compact"] .twr-card__meta { display: none; }
.twr-root[data-density="compact"] .twr-card__actions { gap: 4px; }
.twr-root[data-density="compact"] .twr-btn { height: 20px; }
.twr-root[data-density="compact"] .twr-grid { gap: 6px; }
.twr-card--focus { border-color: ${T.brand}; box-shadow: 0 0 0 1px ${T.brand}; }

.twr-hint { display: flex; align-items: flex-start; gap: 7px; width: 100%; text-align: left;
  border: 1px dashed ${T.border}; border-radius: 8px; background: transparent; padding: 7px 9px;
  color: ${T.text2}; font: inherit; font-size: 11px; line-height: 1.55; cursor: pointer;
  transition: border-color .12s ease, background .12s ease, color .12s ease; }
.twr-hint:hover { border-color: color-mix(in srgb, ${T.brand} 60%, transparent); background: color-mix(in srgb, ${T.brand} 6%, transparent); color: ${T.text}; }
.twr-hint:focus-visible { outline: 2px solid ${T.brand}; outline-offset: 1px; }
.twr-hint__idx { flex: 0 0 auto; width: 14px; height: 14px; border-radius: 4px; display: inline-flex; align-items: center;
  justify-content: center; font-size: 9px; background: ${T.surface2}; color: ${T.text2}; margin-top: 1px; }

.twr-skel { height: 10px; border-radius: 4px;
  background: linear-gradient(90deg, ${T.surface} 25%, ${T.surface2} 37%, ${T.surface} 63%);
  background-size: 400% 100%; animation: twr-shimmer 1.5s ease infinite; }
@keyframes twr-shimmer { 0% { background-position: 100% 0; } 100% { background-position: 0 0; } }

.twr-banner { display: flex; gap: 8px; align-items: flex-start; padding: 7px 9px; border-radius: 8px; font-size: 11px; line-height: 1.55; }

.twr-divider { height: 1px; background: ${T.border}; flex: 1; min-width: 8px; }
.twr-plus { flex: 0 0 auto; width: 18px; height: 18px; border-radius: 5px; border: 1px solid ${T.border}; color: ${T.text2};
  background: transparent; cursor: pointer; font-size: 11px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; }
.twr-plus:hover { background: ${T.surface2}; color: ${T.text}; }

.twr-entry { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 7px; border-radius: 7px;
  border: 1px solid transparent; background: transparent; color: inherit; font: inherit; font-size: 11px; line-height: 1;
  cursor: pointer; white-space: nowrap; transition: background .12s ease, border-color .12s ease, color .12s ease; }
.twr-entry:hover { background: ${T.surface2}; border-color: ${T.border}; }
.twr-entry:focus-visible { outline: 2px solid ${T.brand}; outline-offset: 1px; }
.twr-entry[data-urgent="1"] { color: ${T.bad}; border-color: color-mix(in srgb, ${T.bad} 45%, transparent); background: color-mix(in srgb, ${T.bad} 9%, transparent); }
.twr-entry__badge { min-width: 14px; height: 14px; padding: 0 4px; border-radius: 999px; background: ${T.bad}; color: #fff;
  font-size: 9px; line-height: 14px; text-align: center; font-variant-numeric: tabular-nums; }

.twr-log { margin: 0; padding: 7px 8px; border-radius: 6px; border: 1px solid ${T.border};
  background: color-mix(in srgb, currentColor 5%, transparent); font-family: ${T.mono}; font-size: 10px;
  line-height: 1.5; white-space: pre-wrap; word-break: break-word; max-height: 190px; overflow: auto; color: ${T.text2}; }
.twr-clamp2 { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.twr-clamp3 { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.twr-num { font-variant-numeric: tabular-nums; }
.twr-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

@media (prefers-reduced-motion: reduce) {
  .twr-root *, .twr-entry { animation: none !important; transition: none !important; }
}
`
    // #endregion
    // #region store
    function createStore() {
      let state = {
        ok: false,
        loading: true,
        error: '',
        at: 0,
        counts: EMPTY_COUNTS,
        attention: [],
        flights: [],
        schedules: [],
      }
      const listeners = new Set()
      let timer = null
      let inflight = false
      let fullWanters = 0

      function get() {
        return state
      }

      function emit() {
        listeners.forEach((listener) => {
          try {
            listener()
          } catch {
            /* 一个订阅者出错不影响其它订阅者 */
          }
        })
      }

      function put(patch) {
        state = Object.assign({}, state, patch)
        emit()
      }

      async function refresh() {
        if (inflight) return
        inflight = true
        const full = fullWanters > 0
        try {
          const response = await fetch(API + (full ? '' : '?counts=1'), {
            cache: 'no-store',
            headers: { accept: 'application/json' },
          })
          if (!response.ok) throw new Error('HTTP ' + response.status)
          const data = await response.json()
          if (!data || data.ok !== true) {
            put({ ok: false, loading: false, error: String((data && data.error) || 'bad-payload') })
            return
          }
          // 0.12.15 修：以前这里只拷了 counts/attention/flights/schedules，
          // 把 caps / policy / version / recent 全丢了——真机上「建目标」「接手」依赖 caps 就永远不出现，
          // 页脚也不显示版本号与「N 项不可用」。渲染测试喂的是手写快照，所以一直没逮到。
          put({
            ok: true,
            loading: false,
            error: '',
            at: Number(data.at) || Date.now(),
            version: typeof data.version === 'string' ? data.version : state.version || '',
            caps: data.caps && typeof data.caps === 'object' ? data.caps : null,
            policy: data.policy && typeof data.policy === 'object' ? data.policy : state.policy || null,
            policyWarnings: Array.isArray(data.policyWarnings) ? data.policyWarnings : [],
            stream: data.stream && typeof data.stream === 'object' ? data.stream : state.stream || null,
            counts: data.counts || EMPTY_COUNTS,
            attention: Array.isArray(data.attention) ? data.attention : [],
            flights: full && Array.isArray(data.flights) ? data.flights : full ? [] : state.flights,
            schedules: full && Array.isArray(data.schedules) ? data.schedules : full ? [] : state.schedules,
            recent: full && Array.isArray(data.recent) ? data.recent : full ? [] : state.recent || [],
          })
        } catch (error) {
          put({ ok: false, loading: false, error: String(error && error.message ? error.message : error) })
        } finally {
          inflight = false
        }
      }

      function loop() {
        if (timer !== null) clearTimeout(timer)
        const delay = fullWanters > 0 ? 4000 : 9000
        timer = setTimeout(() => {
          if (!document.hidden) refresh()
          loop()
        }, delay)
      }

      function onVisibility() {
        if (!document.hidden) refresh()
      }

      function subscribe(listener) {
        listeners.add(listener)
        if (listeners.size === 1) {
          document.addEventListener('visibilitychange', onVisibility)
          refresh()
          loop()
        }
        return () => {
          listeners.delete(listener)
          if (listeners.size === 0) {
            document.removeEventListener('visibilitychange', onVisibility)
            if (timer !== null) clearTimeout(timer)
            timer = null
          }
        }
      }

      function wantFull(on) {
        fullWanters += on ? 1 : -1
        if (fullWanters < 0) fullWanters = 0
      }

      return { get, subscribe, refresh, wantFull }
    }
    // #endregion

    // #region markdown（只渲染报告里会出现的语法，不引第三方库）
    /** 行内：只处理 **加粗**。 */
    function inlineNodes(text) {
      const parts = String(text).split('**')
      return parts.map((part, index) =>
        index % 2 === 1
          ? h('strong', { key: 'b' + index, style: { fontWeight: 600, color: T.text } }, part)
          : part,
      )
    }

    /** 报告 Markdown → React 节点：# / ## / - / 缩进子项 / --- / 段落。 */
    function renderReportMarkdown(markdown) {
      const lines = String(markdown || '').split('\n')
      const blocks = []
      let list = null
      const flush = () => {
        if (list !== null) {
          blocks.push(h('ul', { key: 'ul' + blocks.length, style: { margin: '2px 0 6px', paddingLeft: 18 } }, list))
          list = null
        }
      }
      for (const line of lines) {
        if (line.startsWith('## ')) {
          flush()
          blocks.push(
            h(
              'div',
              {
                key: 'h2' + blocks.length,
                style: {
                  fontSize: 10,
                  letterSpacing: '0.06em',
                  color: T.text2,
                  fontWeight: 600,
                  margin: '12px 0 5px',
                  paddingBottom: 4,
                  borderBottom: '1px solid ' + T.border,
                },
              },
              line.slice(3),
            ),
          )
          continue
        }
        if (line.startsWith('# ')) {
          flush()
          blocks.push(
            h(
              'div',
              { key: 'h1' + blocks.length, style: { fontSize: 13, fontWeight: 600, color: T.text, margin: '0 0 6px' } },
              line.slice(2),
            ),
          )
          continue
        }
        if (line.trim() === '---') {
          flush()
          blocks.push(h('div', { key: 'hr' + blocks.length, style: { height: 1, background: T.border, margin: '10px 0 6px' } }))
          continue
        }
        if (line.startsWith('  - ') || line.startsWith('- ')) {
          const sub = line.startsWith('  - ')
          const body = sub ? line.slice(4) : line.slice(2)
          if (list === null) list = []
          list.push(
            h(
              'li',
              {
                key: 'li' + blocks.length + ':' + list.length,
                style: sub
                  ? { marginLeft: 14, listStyle: 'circle', color: T.muted, fontSize: 10.5, lineHeight: 1.55 }
                  : { fontSize: 11, lineHeight: 1.6, color: T.text2 },
              },
              inlineNodes(body),
            ),
          )
          continue
        }
        if (line.trim().length === 0) {
          flush()
          continue
        }
        flush()
        blocks.push(
          h('div', { key: 'p' + blocks.length, style: { fontSize: 11, lineHeight: 1.6, color: T.text2, margin: '2px 0' } }, inlineNodes(line)),
        )
      }
      flush()
      return blocks
    }
    // #endregion

    // #region notifications
    const NOTIFY_KEY = 'dsh-tower.notify.v1'
    const NOTIFIED_KEY = 'dsh-tower.notified.v1'
    const NOTIFY_WINDOW_MS = 6 * 60 * 60 * 1000
    /** 未处理的紧急项多久升级重提醒一次；最多提醒 ESCALATE_MAX 次。 */
    const ESCALATE_AFTER_MS = 30 * 60 * 1000
    const ESCALATE_MAX = 2

    /** 兼容两种存储：老格式是时间戳数字，新格式是 {at, count}。 */
    function notifiedEntryOf(value) {
      if (typeof value === 'number') return { at: value, count: 1 }
      if (value && typeof value === 'object') return { at: Number(value.at) || 0, count: Number(value.count) || 1 }
      return { at: 0, count: 0 }
    }
    /** 同一 tick 内多个组件（入口/面板）同时刷新时，防止重复弹。 */
    const notifiedNow = new Set()

    function readNotifyOn() {
      try {
        return window.localStorage.getItem(NOTIFY_KEY) === 'on'
      } catch {
        return false
      }
    }

    function writeNotifyOn(on) {
      try {
        window.localStorage.setItem(NOTIFY_KEY, on ? 'on' : 'off')
      } catch {
        /* 不持久也不影响本轮 */
      }
    }

    function announceNotifyChange() {
      try {
        window.dispatchEvent(new Event('dsh-tower:notify'))
      } catch {
        /* 事件不可用就只影响跨组件同步 */
      }
    }

    /**
     * 提示音：不开音频文件、不加依赖，用 Web Audio 合成两声短音。
     * 只在「系统通知已经弹出」之后响，因此完全复用 6h 去重与升级策略，不会多吵一次。
     * 默认关闭：值守台的第一原则是不打扰。
     */
    const SOUND_KEY = 'dsh-tower.sound.v1'

    function readSound() {
      try {
        return window.localStorage.getItem(SOUND_KEY) === 'on'
      } catch {
        return false
      }
    }

    function writeSound(on) {
      try {
        window.localStorage.setItem(SOUND_KEY, on ? 'on' : 'off')
      } catch {
        /* 不持久也不影响本轮 */
      }
    }

    let audioCtx = null
    /**
     * 提示音分级：urgent（要人马上处理）三连音偏高偏急，waiting 双音偏柔。
     * 不追求音效库，只要关着面板也听得出「这次要不要起身」。
     */
    function playChime(level) {
      try {
        const Ctor = window.AudioContext || window.webkitAudioContext
        if (!Ctor) return false
        if (!audioCtx) audioCtx = new Ctor()
        if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') audioCtx.resume()
        const start = audioCtx.currentTime
        const tones =
          level === 'urgent'
            ? [
                { freq: 988, at: 0, gain: 0.075 },
                { freq: 784, at: 0.12, gain: 0.075 },
                { freq: 988, at: 0.24, gain: 0.075 },
              ]
            : [
                { freq: 880, at: 0, gain: 0.06 },
                { freq: 660, at: 0.14, gain: 0.06 },
              ]
        for (const tone of tones) {
          const osc = audioCtx.createOscillator()
          const gain = audioCtx.createGain()
          osc.type = 'sine'
          osc.frequency.value = tone.freq
          gain.gain.setValueAtTime(0.0001, start + tone.at)
          gain.gain.exponentialRampToValueAtTime(tone.gain, start + tone.at + 0.02)
          gain.gain.exponentialRampToValueAtTime(0.0001, start + tone.at + 0.16)
          osc.connect(gain)
          gain.connect(audioCtx.destination)
          osc.start(start + tone.at)
          osc.stop(start + tone.at + 0.18)
        }
        return true
      } catch {
        return false
      }
    }

    const VIEW_KEY = 'dsh-tower.view.v1'
    /** 上一次报告的计数快照：只用于「较上次」对比，不存报告正文。 */
    const REPORT_KEY = 'dsh-tower.report.v1'

    function readView() {
      try {
        const raw = window.localStorage.getItem(VIEW_KEY)
        const parsed = raw ? JSON.parse(raw) : null
        const sort = parsed && (parsed.sort === 'recent' || parsed.sort === 'name') ? parsed.sort : 'attention'
        return {
          sort,
          onlyAttention: Boolean(parsed && parsed.onlyAttention),
          collapsed: (parsed && parsed.collapsed) || {},
          query: parsed && typeof parsed.query === 'string' ? parsed.query : '',
        }
      } catch {
        return { sort: 'attention', onlyAttention: false, collapsed: {}, query: '' }
      }
    }

    function writeView(value) {
      try {
        window.localStorage.setItem(VIEW_KEY, JSON.stringify(value))
      } catch {
        /* 隐私模式下不持久 */
      }
    }

    function readNotified() {
      try {
        const raw = window.localStorage.getItem(NOTIFIED_KEY)
        const parsed = raw ? JSON.parse(raw) : null
        return parsed && typeof parsed === 'object' ? parsed : {}
      } catch {
        return {}
      }
    }

    function writeNotified(map) {
      try {
        const now = Date.now()
        const pruned = {}
        for (const key of Object.keys(map)) {
          const entry = notifiedEntryOf(map[key])
          if (entry.at > 0 && now - entry.at < NOTIFY_WINDOW_MS) pruned[key] = entry
        }
        window.localStorage.setItem(NOTIFIED_KEY, JSON.stringify(pruned))
      } catch {
        /* 同上 */
      }
    }

    /**
     * 航班分组：按工作区归堆，组内按「待处置优先 / 最近活动 / 名称」排序。
     * 只有一组时调用方直接平铺（避免给单会话用户增加噪音）。
     */
    function groupFlights(flights, sortMode, urgentSessions) {
      const groups = new Map()
      for (const flight of flights || []) {
        const name = flight.cwdName || ''
        if (!groups.has(name)) groups.set(name, [])
        groups.get(name).push(flight)
      }
      const urgentRank = (flight) => (urgentSessions && urgentSessions.has(flight.sessionId) ? 0 : 1)
      const byRecent = (a, b) => (Number(b.lastEventAt) || 0) - (Number(a.lastEventAt) || 0)
      const compare =
        sortMode === 'recent'
          ? byRecent
          : sortMode === 'name'
            ? (a, b) => String(a.cwdName || '').localeCompare(String(b.cwdName || '')) || byRecent(a, b)
            : (a, b) => urgentRank(a) - urgentRank(b) || byRecent(a, b)
      const out = []
      for (const [name, list] of groups) {
        list.sort(compare)
        out.push({
          name,
          flights: list,
          urgent: list.filter((flight) => urgentSessions && urgentSessions.has(flight.sessionId)).length,
        })
      }
      out.sort(
        (a, b) =>
          b.urgent - a.urgent ||
          (Number(b.flights[0] && b.flights[0].lastEventAt) || 0) - (Number(a.flights[0] && a.flights[0].lastEventAt) || 0) ||
          a.name.localeCompare(b.name),
      )
      return out
    }

    /** 已消失的待处置项要从"已提醒"里忘掉，否则同类问题以后不会再提醒。 */
    function pruneSeen(seen, attention) {
      const live = new Set((attention || []).map((item) => [item.code, item.sessionId, item.jobId || ''].join(':')))
      const out = {}
      for (const key of Object.keys(seen || {})) {
        if (live.has(key)) out[key] = seen[key]
      }
      return out
    }

    /**
     * 哪些待处置项值得弹通知：只弹 urgent；同一条 6 小时内不重复；
     * 但**未处理满 30 分钟会升级重提醒**（最多 2 次），避免紧急项静默沉底。
     * 纯函数，便于离线断言（真机弹窗无法在无浏览器环境下验证）。
     */
    function notificationCandidates(attention, seen, now, onlyUrgent) {
      const out = []
      const urgentOnly = onlyUrgent !== false
      for (const item of attention || []) {
        if (!item) continue
        if (urgentOnly && item.level !== 'urgent') continue
        const key = [item.code, item.sessionId, item.jobId || ''].join(':')
        const entry = notifiedEntryOf(seen && seen[key])
        if (entry.at > 0) {
          // 提醒过但还没人处理：到点升级一次（最多 ESCALATE_MAX 次），而不是永远沉默。
          const escalated = entry.count < ESCALATE_MAX && now - entry.at >= ESCALATE_AFTER_MS
          const quiet = now - entry.at < NOTIFY_WINDOW_MS
          if (quiet && !escalated) continue
          if (!escalated && entry.count >= ESCALATE_MAX) continue
          out.push({ key, item, escalate: escalated, next: { at: now, count: entry.count + (escalated ? 1 : 0) } })
          continue
        }
        out.push({ key, item, escalate: false, next: { at: now, count: 1 } })
      }
      return out
    }

    // #region 降噪：同会话合并 / 忽略本次 / 静音 1 小时；以及首次上手进度
    const SNOOZE_KEY = 'dsh-tower.snooze.v1'
    const MUTE_KEY = 'dsh-tower.mute.v1'
    const IGNORED_KEY = 'dsh-tower.ignored.v1'
    const ONBOARD_KEY = 'dsh-tower.onboard.v1'
    const MUTE_MS = 60 * 60 * 1000

    /** 一条待处置的唯一键：与通知去重、稍后、忽略共用同一套口径。 */
    function attentionKeyOf(item) {
      return [item.code, item.sessionId, item.jobId || ''].join(':')
    }

    function readLocalMap(key) {
      try {
        const raw = window.localStorage.getItem(key)
        const parsed = raw ? JSON.parse(raw) : null
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
      } catch {
        return {}
      }
    }

    function writeLocalMap(key, value) {
      try {
        window.localStorage.setItem(key, JSON.stringify(value))
      } catch {
        /* 隐私模式下不持久，本轮仍生效 */
      }
    }

    function readSnoozeMap() {
      return readLocalMap(SNOOZE_KEY)
    }
    function readMuteMap() {
      return readLocalMap(MUTE_KEY)
    }
    function readIgnoredMap() {
      return readLocalMap(IGNORED_KEY)
    }

    /** 「忽略本次」：条目还在就继续忽略；条目消失（已处理 / 作业被清掉）就自动忘掉，以后再出现会重新提醒。 */
    function pruneIgnored(map, attention) {
      const live = new Set((attention || []).filter(Boolean).map(attentionKeyOf))
      const out = {}
      for (const key of Object.keys(map || {})) {
        if (live.has(key)) out[key] = map[key]
      }
      return out
    }

    /**
     * 「需要你」降噪过滤：被静音的会话、被忽略的本条、还在稍后窗口里的条目都挡掉。
     * 返回可见条目与各类被收起（隐藏）的数量——只做过滤，不改原始数据。
     */
    function filterAttention(attention, opts) {
      const now = Number(opts && opts.now) || 0
      const snooze = (opts && opts.snooze) || {}
      const mute = (opts && opts.mute) || {}
      const ignored = (opts && opts.ignored) || {}
      const items = []
      let snoozed = 0
      let muted = 0
      let ignoredCount = 0
      for (const item of attention || []) {
        if (!item) continue
        const mutedUntil = Number(mute[item.sessionId])
        if (Number.isFinite(mutedUntil) && mutedUntil > now) {
          muted += 1
          continue
        }
        if (Object.prototype.hasOwnProperty.call(ignored, attentionKeyOf(item))) {
          ignoredCount += 1
          continue
        }
        const snoozedUntil = Number(snooze[attentionKeyOf(item)])
        if (Number.isFinite(snoozedUntil) && snoozedUntil > now) {
          snoozed += 1
          continue
        }
        items.push(item)
      }
      return { items, snoozed, muted, ignored: ignoredCount }
    }

    /**
     * 按会话把「需要你」合并成组：组的顺序按组内首条出现的位置（服务端已按紧急度排好），
     * 组内保持原顺序。同会话有多条时，面板默认只露第一条，其余折起来（「同一会话还有 N 条」）。
     */
    function groupAttention(attention) {
      const groups = []
      const index = new Map()
      for (const item of attention || []) {
        if (!item) continue
        const sid = String(item.sessionId || '')
        if (!index.has(sid)) {
          index.set(sid, groups.length)
          groups.push({ sessionId: sid, label: item.label || '', items: [] })
        }
        groups[index.get(sid)].items.push(item)
      }
      return groups
    }

    /** 通知引擎用：被静音 / 忽略 / 稍后的条目不弹（面板与通知同一口径）。 */
    function audibleAttention(attention, now) {
      return filterAttention(attention, {
        snooze: readSnoozeMap(),
        mute: readMuteMap(),
        ignored: pruneIgnored(readIgnoredMap(), attention),
        now,
      }).items
    }

    /** 首次上手进度：只存四个布尔（dismissed / sent / takeover / report），不含任何内容。 */
    function readOnboard() {
      const raw = readLocalMap(ONBOARD_KEY)
      return {
        dismissed: Boolean(raw.dismissed),
        sent: Boolean(raw.sent),
        takeover: Boolean(raw.takeover),
        report: Boolean(raw.report),
      }
    }

    function writeOnboard(value) {
      writeLocalMap(ONBOARD_KEY, {
        dismissed: Boolean(value.dismissed),
        sent: Boolean(value.sent),
        takeover: Boolean(value.takeover),
        report: Boolean(value.report),
      })
    }
    // #endregion

    // #region atoms
    function Glyph(props) {
      const size = props && props.size ? props.size : 14
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block', flex: '0 0 auto' },
        },
        h('path', { d: 'M7 21h10' }),
        h('path', { d: 'M10.3 21 11.3 11.2h1.4l1 9.8' }),
        h('path', { d: 'M9.1 11.2h5.8l-1-4.2h-3.8z' }),
        h('circle', { cx: 12, cy: 4.4, r: 1.5 }),
      )
    }

    /** 区块小图标：航班 / 需要你 / 后台 / 定时，统一 1.6 描边。 */
    function SectionIcon(props) {
      const kind = props.kind
      const common = {
        width: 12,
        height: 12,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        style: { display: 'block', flex: '0 0 auto' },
      }
      if (kind === 'attention') {
        return h('svg', common, h('path', { d: 'M12 9v4' }), h('path', { d: 'M12 17h.01' }), h('path', { d: 'M10.3 3.9 2.6 17a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z' }))
      }
      if (kind === 'jobs') {
        return h('svg', common, h('path', { d: 'm4 17 6-6-6-6' }), h('path', { d: 'M12 19h8' }))
      }
      if (kind === 'recent') {
        return h('svg', common, h('path', { d: 'M3.5 12a8.5 8.5 0 1 0 2.6-6.1' }), h('path', { d: 'M3.5 4.5V10h5.5' }), h('path', { d: 'M12 8v4.5l3 1.8' }))
      }
      if (kind === 'schedules') {
        return h('svg', common, h('circle', { cx: 12, cy: 12, r: 8.5 }), h('path', { d: 'M12 7.5V12l3 2' }))
      }
      return h('svg', common, h('path', { d: 'M3 12h4l2-6 3 12 2-6h5' }))
    }

    function StatusDot(props) {
      return h('span', {
        className: 'twr-dot' + (props.live ? ' twr-dot--live' : ''),
        style: { background: props.color, color: props.color },
      })
    }

    function Chip(props) {
      const color = props.color || T.text2
      return h(
        'span',
        {
          className: 'twr-chip',
          style: {
            color,
            borderColor: 'color-mix(in srgb, ' + color + ' 42%, transparent)',
            background: 'color-mix(in srgb, ' + color + ' 10%, transparent)',
          },
        },
        props.children,
      )
    }

    function Button(props) {
      const tone = props.tone ? ' twr-btn--' + props.tone : ''
      return h(
        'button',
        {
          type: 'button',
          disabled: Boolean(props.disabled),
          title: props.title || undefined,
          onClick: props.disabled ? undefined : props.onClick,
          className: 'twr-btn' + tone,
          'aria-label': props.ariaLabel || props.title || undefined,
        },
        props.children,
      )
    }

    function IconButton(props) {
      return h(
        'button',
        {
          type: 'button',
          title: props.title || undefined,
          'aria-label': props.title || undefined,
          onClick: props.onClick,
          className: 'twr-icon-btn',
          'data-spin': props.spin ? '1' : '0',
        },
        props.children,
      )
    }

    function SectionTitle(props) {
      return h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, letterSpacing: '0.02em', color: T.faint } },
        props.kind ? h(SectionIcon, { kind: props.kind }) : null,
        h('span', { style: { color: T.text2, fontWeight: 600 } }, props.title),
        props.count ? h('span', { className: 'twr-num', style: { color: T.faint } }, String(props.count)) : null,
        h('span', { className: 'twr-divider' }),
        props.trailing || null,
      )
    }

    function Section(props) {
      return h(
        'section',
        { className: 'twr-section', style: { display: 'flex', flexDirection: 'column', gap: 7, padding: '11px 12px 0' } },
        h(SectionTitle, { title: props.title, count: props.count, kind: props.kind, trailing: props.trailing }),
        props.children,
      )
    }

    function Skeleton() {
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 7, padding: '4px 0' } },
        ['62%', '84%', '48%'].map((width, index) =>
          h('div', { key: index, className: 'twr-skel', style: { width } }),
        ),
      )
    }

    function EmptyLine(props) {
      return h('div', { style: { fontSize: 11, color: T.faint, lineHeight: 1.6, padding: '1px 0 3px' } }, props.children)
    }

    /** 空态不是「没东西」，而是三条可直接复制发给 agent 的起手式。 */
    function EmptyGuide(props) {
      const t = props.t
      const onCopy = props.onCopy
      const copied = props.copied
      const steps = [
        { key: 'goal', label: t('empty.flights.t1'), prompt: t('empty.flights.p1') },
        { key: 'job', label: t('empty.flights.t2'), prompt: t('empty.flights.p2') },
        { key: 'schedule', label: t('empty.flights.t3'), prompt: t('empty.flights.p3') },
      ]
      return h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: 7,
            padding: '12px 11px 13px',
            border: '1px solid ' + T.border,
            borderRadius: 10,
            background: T.surface,
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, color: T.text2, fontSize: 12 } },
          h(Glyph, { size: 15 }),
          h('span', { style: { fontWeight: 600 } }, t('empty.flights.title')),
          h('span', { style: { flex: 1 } }),
          h('span', { style: { fontSize: 10, color: T.faint } }, t('empty.flights.hint')),
        ),
        steps.map((step) =>
          h(
            'button',
            {
              key: step.key,
              type: 'button',
              className: 'twr-hint',
              title: t('empty.flights.copyHint'),
              onClick: () => onCopy(step.key, step.prompt),
            },
            h('span', { className: 'twr-hint__idx' }, copied === step.key ? '✓' : '＋'),
            h('span', { style: { flex: 1, minWidth: 0 } }, step.label),
          ),
        ),
        h('div', { style: { fontSize: 10, color: T.faint } }, t('empty.flights.foot')),
      )
    }
    // #endregion
    // #region panel
    function makePanel(ctx, t, store) {
      const DENSITY_KEY = 'dsh-tower.density.v1'
      const SECTIONS_KEY = 'dsh-tower.sections.v1'

      function readDensity() {
        try {
          return window.localStorage.getItem(DENSITY_KEY) === 'compact' ? 'compact' : 'comfortable'
        } catch {
          return 'comfortable'
        }
      }

      function readSections() {
        try {
          const raw = window.localStorage.getItem(SECTIONS_KEY)
          const parsed = raw ? JSON.parse(raw) : null
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
        } catch {
          return {}
        }
      }

      function writeSections(value) {
        try {
          window.localStorage.setItem(SECTIONS_KEY, JSON.stringify(value))
        } catch {
          /* 隐私模式下不持久，本轮仍生效 */
        }
      }
      const SNOOZE_MS = 30 * 60 * 1000

      function readSnooze() {
        try {
          const raw = window.localStorage.getItem(SNOOZE_KEY)
          const parsed = raw ? JSON.parse(raw) : null
          return parsed && typeof parsed === 'object' ? parsed : {}
        } catch {
          return {}
        }
      }

      function writeSnooze(map) {
        try {
          window.localStorage.setItem(SNOOZE_KEY, JSON.stringify(map))
        } catch {
          /* 隐私模式下写不进去：本轮仍然生效，只是不持久 */
        }
      }

      function attentionKey(item) {
        return [item.code, item.sessionId, item.jobId || ''].join(':')
      }

      function copyText(value) {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            const pending = navigator.clipboard.writeText(value)
            if (pending && typeof pending.catch === 'function') pending.catch(() => {})
            return true
          }
        } catch {
          /* 落到下面的兜底 */
        }
        // 兜底：headless / 非安全上下文里 clipboard API 可能缺失，用选区复制再试一次。
        try {
          const area = document.createElement('textarea')
          area.value = value
          area.setAttribute('readonly', '')
          area.style.position = 'fixed'
          area.style.opacity = '0'
          document.body.appendChild(area)
          area.select()
          const ok = document.execCommand && document.execCommand('copy')
          document.body.removeChild(area)
          return Boolean(ok)
        } catch {
          return false
        }
      }

      function useSnapshot() {
        const [snapshot, setSnapshot] = React.useState(store.get())
        React.useEffect(() => {
          store.wantFull(true)
          const unsubscribe = store.subscribe(() => setSnapshot(store.get()))
          return () => {
            unsubscribe()
            store.wantFull(false)
          }
        }, [])
        return snapshot
      }

      function useAction() {
        const [pending, setPending] = React.useState('')
        const [error, setError] = React.useState('')
        const run = React.useCallback(async (key, payload) => {
          setPending(key)
          setError('')
          try {
            const response = await fetch(API, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
            })
            const data = await response.json().catch(() => null)
            if (!data || data.ok !== true) throw new Error((data && data.error) || 'HTTP ' + response.status)
            await store.refresh()
            return true
          } catch (actionError) {
            setError(String(actionError && actionError.message ? actionError.message : actionError))
            return false
          } finally {
            setPending('')
          }
        }, [])
        return { pending, error, run, clear: () => setError('') }
      }

      function openSession(sessionId) {
        openSessionById(ctx, sessionId)
      }

      function GoalLine(props) {
        const goal = props.goal
        const now = props.now
        const color = phaseColor(goal.phase)
        const max = goal.maxGoalRounds || 0
        const rounds = goal.roundsStarted || 0
        const ratio = max > 0 ? Math.min(1, rounds / max) : 0
        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 } },
          h('div', { className: 'twr-clamp3', style: { fontSize: 12, lineHeight: 1.55, color: T.text } }, goal.objective),
          max > 0
            ? h(
                'div',
                { style: { height: 2, borderRadius: 999, background: T.surface2, overflow: 'hidden' } },
                h('div', { style: { width: Math.max(4, ratio * 100) + '%', height: '100%', background: color } }),
              )
            : null,
          goal.phase === 'blocked' && goal.blockedMessage
            ? h(
                'div',
                {
                  style: {
                    fontSize: 11,
                    lineHeight: 1.55,
                    padding: '4px 7px',
                    borderRadius: 6,
                    color: T.bad,
                    background: 'color-mix(in srgb, ' + T.bad + ' 9%, transparent)',
                    border: '1px solid color-mix(in srgb, ' + T.bad + ' 24%, transparent)',
                  },
                },
                goal.blockedMessage,
              )
            : null,
        )
      }

      function JobLog(props) {
        const log = props.log
        const t = props.t
        if (log.loading) {
          return h('div', { style: { padding: '2px 0' } }, h(Skeleton, null))
        }
        if (log.error) {
          return h(
            'div',
            {
              style: {
                fontSize: 10,
                lineHeight: 1.5,
                color: T.bad,
                padding: '4px 6px',
                borderRadius: 6,
                background: 'color-mix(in srgb, ' + T.bad + ' 8%, transparent)',
              },
            },
            log.error,
          )
        }
        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 } },
          h('pre', { className: 'twr-log' }, log.text && log.text.length > 0 ? log.text : t('job.logEmpty')),
          log.truncated || log.lossy
            ? h(
                'div',
                { style: { fontSize: 9.5, color: T.faint } },
                [log.truncated ? t('job.logLeft', { n: formatBytes(log.from) }) : '', log.lossy ? t('job.logLossy') : '']
                  .filter(Boolean)
                  .join(' · '),
              )
            : null,
        )
      }

      function FlightCard(props) {
        const flight = props.flight
        const action = props.action
        const now = props.now
        const current = props.current
        const focused = props.focused
        const armed = props.armed
        const requestConfirm = props.requestConfirm
        const canCreate = props.canCreate
        const creating = props.createFor === flight.sessionId
        const objective = props.objective
        const onStartCreate = props.onStartCreate
        const onChangeObjective = props.onChangeObjective
        const onCancelCreate = props.onCancelCreate
        const onCreate = props.onCreate
        const onCopyGoalPrompt = props.onCopyGoalPrompt
        const goal = flight.goal
        const silentMs = flight.lastEventAt ? Math.max(0, now - flight.lastEventAt) : 0
        const silentMin = Math.floor(silentMs / 60000)
        // 与宿主同一阈值：执行中但 10 分钟没有新事件 → 标「可能卡住」，不擅自处理。
        const stalled = flight.running && silentMs > 10 * 60 * 1000
        const liveJobs = flight.jobs.filter((job) => job.status === 'running' || job.status === 'stopping')
        const failedJobs = flight.jobs.filter((job) => job.status === 'failed')
        const goalKey = 'goal:' + flight.sessionId + ':'
        const busy = action.pending.indexOf(goalKey) === 0
        const meta = flightMetaParts(flight, now, t).join(' · ')
        const outputs = Array.isArray(flight.outputs) ? flight.outputs : []
        const [showOutputs, setShowOutputs] = React.useState(false)
        const [copiedOut, setCopiedOut] = React.useState('')
        const copyOutput = (out) => {
          copyText(out.path)
          setCopiedOut(out.path)
          window.setTimeout(() => setCopiedOut((value) => (value === out.path ? '' : value)), 1500)
        }

        return h(
          'article',
          { className: 'twr-card' + (focused ? ' twr-card--focus' : '') },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
            h(StatusDot, { color: flight.running ? T.ok : goal ? phaseColor(goal.phase) : T.idle, live: flight.running }),
            h(
              'span',
              { className: 'twr-ellipsis', style: { fontWeight: 600, fontSize: 12.5, color: T.text, minWidth: 0 } },
              flight.cwdName,
            ),
            current ? h(Chip, { color: T.brand }, t('chip.current')) : null,
            flight.origin === 'subagent' ? h(Chip, { color: T.idle }, t('flight.subagent')) : null,
            h('span', { style: { flex: 1 } }),
            h('span', { className: 'twr-num', style: { fontSize: 10, color: T.faint } }, flight.short),
          ),
          goal ? h(GoalLine, { goal, now }) : null,
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', fontSize: 10, color: T.text2 } },
            flight.running ? h(Chip, { color: T.ok }, t('flight.running')) : null,
            !flight.running && goal && goal.phase !== 'complete'
              ? h(Chip, { color: phaseColor(goal.phase) }, t('phase.' + goal.phase))
              : null,
            !goal ? h(Chip, { color: T.idle }, t('flight.noGoalChip')) : null,
            liveJobs.length > 0 ? h('span', null, t('flight.jobs', { n: liveJobs.length })) : null,
            failedJobs.length > 0 ? h('span', { style: { color: T.bad } }, t('flight.failedJobs', { n: failedJobs.length })) : null,
            stalled
              ? h(Chip, { color: T.warn }, t('flight.stalled') + ' · ' + t('flight.silent', { m: silentMin }))
              : silentMin >= 1
                ? h('span', { style: { color: T.faint } }, t('flight.silent', { m: silentMin }))
                : null,
            h('span', { style: { flex: 1 } }),
            meta.length > 0
              ? h('span', { className: 'twr-card__meta', style: { color: T.faint, whiteSpace: 'nowrap' } }, meta)
              : null,
          ),
          outputs.length > 0
            ? h(
                'div',
                { className: 'twr-outputs' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'twr-outputs__toggle',
                    title: t('outputs.hint'),
                    'aria-expanded': showOutputs,
                    onClick: () => setShowOutputs((value) => !value),
                  },
                  h('span', { className: 'twr-outputs__chev' }, showOutputs ? '▾' : '▸'),
                  h('span', { className: 'twr-outputs__count' }, t('flight.outputs', { n: outputs.length })),
                  h('span', { className: 'twr-ellipsis twr-outputs__last' }, outputs[0].name + (outputs.length > 1 ? ' +' + (outputs.length - 1) : '')),
                  h('span', { className: 'twr-outputs__ago' }, formatElapsed(outputs[0].at, now)),
                ),
                showOutputs
                  ? h(
                      'div',
                      { className: 'twr-outputs__list' },
                      outputs.map((out) =>
                        h(
                          'button',
                          {
                            key: out.path,
                            type: 'button',
                            className: 'twr-outputs__item',
                            title: out.path,
                            onClick: () => copyOutput(out),
                          },
                          h('span', { className: 'twr-outputs__name' }, out.name),
                          h('span', { className: 'twr-outputs__kind' + (out.kind === 'present' ? ' twr-outputs__kind--present' : '') }, t('outputs.kind.' + out.kind)),
                          copiedOut === out.path
                            ? h('span', { className: 'twr-outputs__copied' }, t('outputs.copied'))
                            : out.count > 1
                              ? h('span', { className: 'twr-outputs__times' }, '×' + out.count)
                              : null,
                        ),
                      ),
                    )
                  : null,
              )
            : null,
          h(
            'div',
            { className: 'twr-card__actions', style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginTop: 1 } },
            h(Button, { tone: 'ghost', onClick: () => openSession(flight.sessionId) }, t('act.open')),
            !goal && canCreate && !creating ? h(Button, { onClick: onStartCreate }, t('act.newGoal')) : null,
            // 老宿主没有 goals.create：不退化成"假装建目标"，而是明说只能复制指令
            !goal && !canCreate ? h(Button, { onClick: onCopyGoalPrompt }, t('act.copyGoalPrompt')) : null,
            !goal && creating
              ? h(
                  'div',
                  { style: { display: 'flex', gap: 4, flex: '1 1 100%', marginTop: 2 } },
                  h('input', {
                    value: objective,
                    autoFocus: true,
                    placeholder: t('act.newGoalHint'),
                    onChange: (event) => onChangeObjective(event.target.value),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter') onCreate()
                      if (event.key === 'Escape') onCancelCreate()
                    },
                    style: {
                      flex: 1,
                      minWidth: 0,
                      fontSize: 11,
                      padding: '3px 6px',
                      borderRadius: 6,
                      border: '1px solid ' + T.border,
                      background: T.surface,
                      color: T.text,
                      outline: 'none',
                    },
                  }),
                  h(Button, { tone: 'accent', disabled: String(objective || '').trim().length === 0, onClick: onCreate }, t('act.newGoalCreate')),
                  h(Button, { tone: 'ghost', onClick: onCancelCreate }, t('act.cancel')),
                )
              : null,
            goal && goal.phase === 'active' && goal.activation === 'armed'
              ? h(
                  Button,
                  {
                    disabled: busy,
                    onClick: () =>
                      action.run(goalKey + 'pause', {
                        action: 'goal.pause',
                        sessionId: flight.sessionId,
                        goalId: goal.id,
                        revision: goal.revision,
                      }),
                  },
                  busy ? t('act.working') : t('act.pause'),
                )
              : null,
            goal && (goal.phase === 'paused' || (goal.phase === 'active' && goal.activation !== 'armed'))
              ? h(
                  Button,
                  {
                    disabled: busy,
                    onClick: () =>
                      action.run(goalKey + 'resume', {
                        action: 'goal.resume',
                        sessionId: flight.sessionId,
                        goalId: goal.id,
                        revision: goal.revision,
                      }),
                  },
                  busy ? t('act.working') : t('act.resume'),
                )
              : null,
            goal && goal.phase !== 'complete'
              ? h(
                  Button,
                  {
                    tone: 'accent',
                    disabled: busy,
                    onClick: () =>
                      requestConfirm(goalKey + 'complete', () =>
                        action.run(goalKey + 'complete', {
                          action: 'goal.complete',
                          sessionId: flight.sessionId,
                          goalId: goal.id,
                          revision: goal.revision,
                        }),
                      ),
                  },
                  armed === goalKey + 'complete' ? t('act.confirmComplete') : t('act.complete'),
                )
              : null,
          ),
        )
      }

      /**
       * 失败作业的「接手」：把一句查因/复跑指令直接发回那个会话。
       * 和待处置里的接手走同一条路（session.prompt），省掉「切过去、再描述一遍失败的是哪条」。
       */
      function JobTakeover(props) {
        const action = props.action
        const job = props.job
        const key = 'jobprompt:' + job.id
        const [draft, setDraft] = React.useState(null)
        const busy = action.pending === key
        const draftText = draft === null ? '' : String(draft)
        async function sendDraft() {
          if (busy || draftText.trim().length === 0) return
          const ok = await action.run(key, { action: 'session.prompt', sessionId: props.sessionId, text: draftText.trim() })
          if (ok) setDraft(null)
        }
        if (draft === null) {
          return h(
            Button,
            {
              tone: 'accent',
              title: t('job.takeoverHint'),
              onClick: () => setDraft(t('job.takeoverPrompt', { label: job.label || job.id })),
            },
            t('job.takeover'),
          )
        }
        return h(
          'div',
          { className: 'twr-handoff' },
          h('textarea', {
            className: 'twr-handoff__box',
            value: draftText,
            rows: 2,
            autoFocus: true,
            disabled: busy,
            placeholder: t('act.takeoverHint'),
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                sendDraft()
              }
              if (event.key === 'Escape') setDraft(null)
            },
          }),
          h(
            'div',
            { className: 'twr-handoff__row' },
            h(Button, { tone: 'accent', disabled: busy || draftText.trim().length === 0, onClick: sendDraft }, busy ? t('handoff.sending') : t('handoff.send')),
            h(Button, { tone: 'ghost', disabled: busy, onClick: () => setDraft(null) }, t('act.cancel')),
            h('span', { className: 'twr-handoff__hint' }, t('handoff.hint')),
          ),
        )
      }

      function AttentionItem(props) {
        const item = props.item
        const action = props.action
        const onSnooze = props.onSnooze
        const goal = props.goal
        const urgent = item.level === 'urgent'
        const color = urgent ? T.bad : T.warn
        const jobKey = 'job:' + item.jobId + ':' + item.sessionId
        // 接手：点开后是一段可改的草稿（服务端按 item.code 预填），发送走 session.prompt。
        // 真正发消息的是你自己——塔台只省掉「切过去、重新描述一遍」这两步。
        const promptKey = 'prompt:' + item.sessionId
        const [draft, setDraft] = React.useState(null)
        const canTake = props.canPrompt === true && typeof item.prompt === 'string' && item.prompt.length > 0
        const draftText = draft === null ? '' : String(draft)
        const busy = action.pending === promptKey
        async function sendDraft() {
          if (busy || draftText.trim().length === 0) return
          const ok = await action.run(promptKey, { action: 'session.prompt', sessionId: item.sessionId, text: draftText.trim() })
          if (ok) {
            setDraft(null)
            onSnooze(item) // 指令已发出：这一条先收起，别在等 agent 执行时反复催你
            if (typeof props.onTakenOver === 'function') props.onTakenOver(item)
          }
        }
        return h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              padding: '7px 9px 7px 10px',
              borderRadius: 8,
              border: '1px solid ' + (urgent ? 'color-mix(in srgb, ' + T.bad + ' 26%, transparent)' : T.border),
              borderLeft: '3px solid ' + color,
              background: urgent ? 'color-mix(in srgb, ' + T.bad + ' 6%, transparent)' : T.surface,
              minWidth: 0,
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, minWidth: 0 } },
            h('span', { style: { color: T.text, fontWeight: 600, whiteSpace: 'nowrap' } }, item.label),
            h('span', { className: 'twr-ellipsis', style: { color: T.text2, minWidth: 0 } }, item.title),
            h('span', { style: { flex: 1 } }),
            h('span', { className: 'twr-num', style: { color: T.faint, fontSize: 10 } }, t('time.ago', { d: formatElapsed(item.at, props.now) })),
          ),
          item.detail
            ? h('div', { className: 'twr-clamp2', style: { fontSize: 10.5, lineHeight: 1.55, color: T.muted } }, item.detail)
            : null,
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' } },
            item.code === 'job.failed' ? h(Chip, { color: T.bad }, t('job.failed')) : null,
            item.code === 'goal.paused' && goal
              ? h(
                  Button,
                  {
                    tone: 'accent',
                    disabled: action.pending === 'attn:' + item.sessionId,
                    onClick: () =>
                      action.run('attn:' + item.sessionId, {
                        action: 'goal.resume',
                        sessionId: item.sessionId,
                        goalId: goal.id,
                        revision: goal.revision,
                      }),
                  },
                  t('act.resume'),
                )
              : null,
            item.code === 'job.failed' && item.jobId
              ? h(
                  Button,
                  {
                    tone: 'danger',
                    disabled: action.pending === jobKey,
                    onClick: () =>
                      props.requestConfirm(jobKey, () =>
                        action.run(jobKey, { action: 'job.kill', jobId: item.jobId, sessionId: item.sessionId }),
                      ),
                  },
                  props.armed === jobKey ? t('act.confirmKill') : t('act.kill'),
                )
              : null,
            canTake && draft === null
              ? h(Button, { tone: 'accent', title: t('act.takeoverHint'), onClick: () => setDraft(item.prompt) }, t('act.takeover'))
              : null,
            h(Button, { tone: 'ghost', onClick: () => props.onOpen(item.sessionId) }, t('act.open')),
            h('span', { style: { flex: 1 } }),
            h(Button, { tone: 'ghost', title: t('act.snoozeHint'), onClick: () => onSnooze(item) }, t('act.snooze')),
            h(Button, { tone: 'ghost', title: t('act.ignoreHint'), onClick: () => props.onIgnore(item) }, t('act.ignore')),
            h(Button, { tone: 'ghost', title: t('act.muteHint'), onClick: () => props.onMute(item) }, t('act.mute')),
          ),
          draft !== null
            ? h(
                'div',
                { className: 'twr-handoff' },
                h('textarea', {
                  className: 'twr-handoff__box',
                  value: draftText,
                  rows: 2,
                  autoFocus: true,
                  disabled: busy,
                  placeholder: t('act.takeoverHint'),
                  onChange: (event) => setDraft(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault()
                      sendDraft()
                    }
                    if (event.key === 'Escape') setDraft(null)
                  },
                }),
                h(
                  'div',
                  { className: 'twr-handoff__row' },
                  h(Button, { tone: 'accent', disabled: busy || draftText.trim().length === 0, onClick: sendDraft }, busy ? t('handoff.sending') : t('handoff.send')),
                  h(Button, { tone: 'ghost', disabled: busy, onClick: () => setDraft(null) }, t('act.cancel')),
                  h('span', { className: 'twr-handoff__hint' }, t('handoff.hint')),
                ),
              )
            : null,
        )
      }

      /**
       * 首次上手卡片：三步看懂（跑一次 → 接手一次 → 出一页报告），约 1 分钟。
       * 只显示到三步都做过、或用户点「不再提示」为止；进度只存 4 个布尔在本机。
       */
      function OnboardingCard(props) {
        const t = props.t
        const mark = (done) => h('span', { style: { width: 14, flex: '0 0 auto', color: done ? T.ok : T.faint, fontWeight: 700 } }, done ? '✓' : '○')
        const line = (done) => ({ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, lineHeight: 1.5, color: done ? T.faint : T.text2, minWidth: 0 })
        const canTry = props.canPrompt && props.hasFlight
        const hint = props.note || (canTry ? t('onboard.tryHint', { name: props.flightName }) : props.hasFlight ? t('onboard.noPrompt') : t('onboard.noSession'))
        return h(
          'div',
          {
            className: 'twr-onboard',
            style: {
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              margin: '9px 12px 0',
              padding: '10px 10px 10px 11px',
              borderRadius: 10,
              border: '1px solid color-mix(in srgb, ' + T.brand + ' 30%, ' + T.border + ')',
              background: 'color-mix(in srgb, ' + T.brand + ' 5%, ' + T.surface + ')',
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 } },
            h(Glyph, { size: 14 }),
            h('span', { style: { fontWeight: 600, color: T.text } }, t('onboard.title')),
            h('span', { style: { flex: 1 } }),
            h(
              'button',
              { type: 'button', className: 'twr-btn twr-btn--ghost twr-mini', style: { height: 18, padding: '0 6px' }, onClick: props.onDismiss },
              t('onboard.dismiss'),
            ),
          ),
          h(
            'div',
            { style: line(props.steps.one) },
            mark(props.steps.one),
            h('span', { style: { flex: 1, minWidth: 0 } }, t('onboard.step1')),
            canTry
              ? h(Button, { tone: 'accent', disabled: props.busy, onClick: props.onTry }, props.busy ? t('onboard.trying') : t('onboard.try'))
              : null,
            h(
              Button,
              { tone: 'ghost', onClick: () => props.onCopy('onboard', t('onboard.trialPrompt')) },
              props.copied === 'onboard' ? t('onboard.copied') : t('onboard.copy'),
            ),
          ),
          h('div', { style: { fontSize: 10, lineHeight: 1.5, color: props.note ? T.text2 : T.faint, paddingLeft: 20 } }, hint),
          h('div', { style: line(props.steps.two) }, mark(props.steps.two), h('span', null, t('onboard.step2'))),
          h('div', { style: line(props.steps.three) }, mark(props.steps.three), h('span', null, t('onboard.step3'))),
        )
      }

      function PanelBody(props) {
        const snapshot = useSnapshot()
        const action = useAction()
        const now = Date.now()

        const ownSession = props && props.sessionId ? String(props.sessionId) : ''
        const allFlights = snapshot.flights || []
        const allSchedules = snapshot.schedules || []
        const [scope, setScope] = React.useState('all')
        const [snooze, setSnooze] = React.useState(readSnooze)
        const [mute, setMute] = React.useState(readMuteMap)
        const [ignored, setIgnored] = React.useState(readIgnoredMap)
        const [groupOpen, setGroupOpen] = React.useState({})
        const [onboard, setOnboard] = React.useState(readOnboard)
        const [trialBusy, setTrialBusy] = React.useState(false)
        const [trialNote, setTrialNote] = React.useState('')
        const [copied, setCopied] = React.useState('')
        const [density, setDensity] = React.useState(readDensity)
        const [sections, setSections] = React.useState(readSections)
        const [refreshing, setRefreshing] = React.useState(false)
        const [logs, setLogs] = React.useState({})
        const [cursor, setCursor] = React.useState(-1)
        const [view, setView] = React.useState(readView)
        const updateView = React.useCallback((patch) => {
          setView((prev) => {
            const next = Object.assign({}, prev, patch)
            writeView(next)
            return next
          })
        }, [])
        // 破坏性动作两段确认：第一下上膛，4 秒内再点才执行
        const [armed, setArmed] = React.useState('')
        const armTimer = React.useRef(null)
        const requestConfirm = React.useCallback(
          (key, run) => {
            if (armed === key) {
              setArmed('')
              if (armTimer.current) clearTimeout(armTimer.current)
              run()
              return
            }
            setArmed(key)
            if (armTimer.current) clearTimeout(armTimer.current)
            armTimer.current = setTimeout(() => setArmed(''), 4000)
          },
          [armed],
        )
        // 批量处置：多会话时一次暂停/继续所有目标。逐个发，逐个计数，失败如实报。
        const [batchNote, setBatchNote] = React.useState('')
        const [batchBusy, setBatchBusy] = React.useState('')
        async function postOnce(payload) {
          try {
            const response = await fetch(API, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
            })
            const data = await response.json().catch(() => null)
            return Boolean(data && data.ok === true)
          } catch {
            return false
          }
        }
        async function runBatch(verb) {
          const want = verb === 'pause' ? 'active' : 'paused'
          const targets = flights.filter((flight) => flight.goal && flight.goal.phase === want)
          if (targets.length === 0) {
            setBatchNote(t('batch.none'))
            return
          }
          setBatchBusy(verb)
          setBatchNote('')
          let ok = 0
          let fail = 0
          for (const flight of targets) {
            const good = await postOnce({
              action: verb === 'pause' ? 'goal.pause' : 'goal.resume',
              sessionId: flight.sessionId,
              goalId: flight.goal.id,
              revision: flight.goal.revision,
            })
            if (good) ok += 1
            else fail += 1
          }
          setBatchBusy('')
          setBatchNote(fail > 0 ? t('batch.partial', { ok, fail }) : t('batch.done', { ok }))
          store.refresh()
        }

        // 建目标：行内输入，不再只往剪贴板塞一句话
        const [createFor, setCreateFor] = React.useState('')
        const [objective, setObjective] = React.useState('')
        const [capsOpen, setCapsOpen] = React.useState(false)
        const [closed, setClosed] = React.useState({ loading: false, rows: [], error: '', loaded: false })
        const [notifyOn, setNotifyOn] = React.useState(readNotifyOn)
        const [soundOn, setSoundOn] = React.useState(readSound)
        const [notifyNote, setNotifyNote] = React.useState('')
        const [history, setHistory] = React.useState({ loading: false, rows: [], error: '', loaded: false, total: 0, scanned: 0 })
        const [report, setReport] = React.useState({
          loading: false,
          loaded: false,
          markdown: '',
          generatedAt: 0,
          windowHours: 24,
          showPreview: false,
          copied: false,
          delta: '',
          error: '',
        })
        const [weekly, setWeekly] = React.useState({
          loading: false,
          loaded: false,
          markdown: '',
          generatedAt: 0,
          showPreview: false,
          copied: false,
          error: '',
        })
        const [audit, setAudit] = React.useState({
          loading: false,
          loaded: false,
          enabled: false,
          count: 0,
          path: '',
          verify: null,
          error: '',
        })

        const showScope = Boolean(ownSession) && allFlights.length > 1
        const activeScope = showScope ? scope : 'all'
        const flights = activeScope === 'mine' ? allFlights.filter((flight) => flight.sessionId === ownSession) : allFlights
        const urgentSessions = new Set(
          (snapshot.attention || []).filter((item) => item.level === 'urgent').map((item) => item.sessionId),
        )
        const query = String(view.query || '').trim().toLowerCase()
        const hit = (values) => !query || values.some((value) => String(value || '').toLowerCase().indexOf(query) >= 0)
        // 搜索只看「定位信息」：工作区、短 id、预设、目标。不读对话内容。
        const matchedFlights = query
          ? flights.filter((flight) => hit([flight.cwdName, flight.short, flight.agentPreset, flight.goal && flight.goal.objective]))
          : flights
        const shownFlights = view.onlyAttention
          ? matchedFlights.filter((flight) => urgentSessions.has(flight.sessionId))
          : matchedFlights
        const flightGroups = groupFlights(shownFlights, view.sort, urgentSessions)
        const grouped = flightGroups.length > 1
        // 每张卡片的公共 props；分组与平铺共用同一份，避免两处漂移。
        function cardExtras(flight) {
          return {
            now,
            action,
            armed,
            requestConfirm,
            canCreate: Boolean(snapshot.caps && snapshot.caps.goalCreate),
            createFor,
            objective,
            current: Boolean(ownSession) && flight.sessionId === ownSession,
            onStartCreate: () => {
              setCreateFor(flight.sessionId)
              setObjective('')
            },
            onChangeObjective: setObjective,
            onCancelCreate: () => {
              setCreateFor('')
              setObjective('')
            },
            onCopyGoalPrompt: () => onCopy('goal:' + flight.sessionId, t('empty.flights.p1')),
            onCreate: () => {
              const text = String(objective || '').trim()
              if (text.length === 0) return
              action.run('goal:create:' + flight.sessionId, {
                action: 'goal.create',
                sessionId: flight.sessionId,
                objective: text,
              })
              setCreateFor('')
              setObjective('')
            },
          }
        }

        // 分组渲染：只有多个工作区时才显示组头，单工作区保持平铺。
        let cardIndex = 0
        const flightNodes = []
        for (const group of flightGroups) {
          if (grouped) {
            const collapsed = Boolean(view.collapsed[group.name])
            flightNodes.push(
              h(
                'button',
                {
                  key: 'g:' + group.name,
                  type: 'button',
                  className: 'twr-group',
                  onClick: () => updateView({ collapsed: Object.assign({}, view.collapsed, { [group.name]: !collapsed }) }),
                },
                h('span', { className: 'twr-group__name' }, group.name || t('flight.unnamed')),
                h('span', { className: 'twr-group__meta' }, t('flights.groupCount', { n: group.flights.length })),
                group.urgent > 0 ? h('span', { className: 'twr-group__urgent' }, String(group.urgent)) : null,
                h('span', { className: 'twr-group__chev' }, collapsed ? '\u25B8' : '\u25BE'),
              ),
            )
            if (collapsed) continue
          }
          for (const flight of group.flights) {
            const index = cardIndex
            cardIndex += 1
            flightNodes.push(
              h(FlightCard, Object.assign({ key: flight.sessionId, flight, focused: cursor === index }, cardExtras(flight))),
            )
          }
        }

        const schedules =
          activeScope === 'mine'
            ? allSchedules.filter((entry) => entry.targetSessionId === ownSession)
            : allSchedules

        const rawAttention = (snapshot.attention || []).filter(
          (item) => activeScope !== 'mine' || item.sessionId === ownSession,
        )
        const liveIgnored = pruneIgnored(ignored, snapshot.attention || [])
        // 降噪：静音会话 / 忽略本次 / 稍后窗口 里的条目都不出现在「需要你」里（与通知同一口径）
        const decibel = filterAttention(rawAttention, { snooze, mute, ignored: liveIgnored, now })
        const attention = decibel.items.filter((item) => hit([item.label, item.title, item.detail]))
        const hiddenCount = decibel.snoozed + decibel.ignored + decibel.muted

        const goalBySession = {}
        for (const flight of allFlights) goalBySession[flight.sessionId] = flight.goal

        const jobs = []
        for (const flight of flights) {
          for (const job of flight.jobs) {
            if (job.status === 'running' || job.status === 'stopping' || job.status === 'failed') jobs.push({ job, flight })
          }
        }

        const counts = {
          live: flights.length,
          running: flights.filter((flight) => flight.running).length,
          urgent: attention.filter((item) => item.level === 'urgent').length,
          jobsLive: jobs.filter((row) => row.job.status === 'running' || row.job.status === 'stopping').length,
          schedules: schedules.filter((entry) => entry.status === 'active').length,
        }

        function snoozeItem(item) {
          const next = Object.assign({}, snooze, { [attentionKey(item)]: now + SNOOZE_MS })
          setSnooze(next)
          writeSnooze(next)
        }

        function restoreSnoozed() {
          setSnooze({})
          writeSnooze({})
          setIgnored({})
          writeLocalMap(IGNORED_KEY, {})
          setMute({})
          writeLocalMap(MUTE_KEY, {})
        }

        function ignoreItem(item) {
          const next = Object.assign({}, pruneIgnored(ignored, snapshot.attention || []), { [attentionKeyOf(item)]: now })
          setIgnored(next)
          writeLocalMap(IGNORED_KEY, next)
        }

        function muteItem(item) {
          const next = Object.assign({}, mute, { [item.sessionId]: now + MUTE_MS })
          setMute(next)
          writeLocalMap(MUTE_KEY, next)
        }

        function markOnboard(patch) {
          setOnboard((prev) => {
            const next = Object.assign({}, prev, patch)
            writeOnboard(next)
            return next
          })
        }

        // ---- 首次上手：三步进度 + 「试一次」 ----
        const trialFlight = (ownSession && allFlights.find((flight) => flight.sessionId === ownSession)) || allFlights[0] || null
        const trialName = trialFlight ? String(trialFlight.cwdName || trialFlight.label || trialFlight.sessionId) : ''
        const canPrompt = Boolean(snapshot.caps && snapshot.caps.prompt)
        const stepOneDone = Boolean(onboard.sent) || (snapshot.attention || []).some((item) => item && item.code === 'job.failed') || allFlights.some((flight) => (flight.jobs || []).length > 0)
        const stepTwoDone = Boolean(onboard.takeover)
        const stepThreeDone = Boolean(onboard.report)
        const onboardVisible = !onboard.dismissed && !(stepOneDone && stepTwoDone && stepThreeDone)

        async function runTrial() {
          if (!trialFlight || !canPrompt || trialBusy) return
          setTrialNote('')
          setTrialBusy(true)
          const ok = await action.run('onboard:' + trialFlight.sessionId, {
            action: 'session.prompt',
            sessionId: trialFlight.sessionId,
            text: t('onboard.trialPrompt'),
          })
          setTrialBusy(false)
          if (ok) {
            markOnboard({ sent: true })
            setTrialNote(t('onboard.sent', { name: trialName }))
          }
        }

        async function toggleLog(row) {
          const id = row.job.id
          const current = logs[id]
          if (current && current.open) {
            setLogs((prev) => Object.assign({}, prev, { [id]: Object.assign({}, prev[id], { open: false }) }))
            return
          }
          setLogs((prev) => Object.assign({}, prev, { [id]: { open: true, loading: true, text: '', error: '', from: 0, truncated: false, lossy: false } }))
          try {
            const url =
              API +
              '?job=' +
              encodeURIComponent(id) +
              '&session=' +
              encodeURIComponent(row.flight.sessionId) +
              '&tail=4000'
            const response = await fetch(url, { cache: 'no-store', headers: { accept: 'application/json' } })
            const data = await response.json().catch(() => null)
            if (!data || data.ok !== true) throw new Error((data && data.error) || 'HTTP ' + response.status)
            const meta = data.job || {}
            setLogs((prev) =>
              Object.assign({}, prev, {
                [id]: {
                  open: true,
                  loading: false,
                  text: String(data.text || ''),
                  error: '',
                  from: Number(meta.from) || 0,
                  truncated: Boolean(meta.truncated),
                  lossy: Boolean(meta.lossy),
                },
              }),
            )
          } catch (error) {
            setLogs((prev) =>
              Object.assign({}, prev, {
                [id]: {
                  open: true,
                  loading: false,
                  text: '',
                  error: String(error && error.message ? error.message : error),
                  from: 0,
                  truncated: false,
                  lossy: false,
                },
              }),
            )
          }
        }

        function onCopy(key, prompt) {
          copyText(prompt)
          setCopied(key)
          window.setTimeout(() => setCopied(''), 1400)
        }

        function sectionOpen(key, autoValue) {
          return Object.prototype.hasOwnProperty.call(sections, key) ? Boolean(sections[key]) : autoValue
        }

        function toggleSection(key, autoValue) {
          const next = Object.assign({}, sections, { [key]: !sectionOpen(key, autoValue) })
          setSections(next)
          writeSections(next)
        }

        React.useEffect(() => {
          const sync = () => setNotifyOn(readNotifyOn())
          window.addEventListener('dsh-tower:notify', sync)
          window.addEventListener('storage', sync)
          return () => {
            window.removeEventListener('dsh-tower:notify', sync)
            window.removeEventListener('storage', sync)
          }
        }, [])

        function toggleSound() {
          const next = !soundOn
          writeSound(next)
          setSoundOn(next)
          // 打开时立刻响一次：既是反馈，也是试听。
          if (next) playChime()
        }

        async function toggleNotify() {
          setNotifyNote('')
          if (notifyOn) {
            writeNotifyOn(false)
            setNotifyOn(false)
            announceNotifyChange()
            return
          }
          if (typeof Notification === 'undefined') {
            setNotifyNote(t('notify.unsupported'))
            return
          }
          let permission = Notification.permission
          if (permission === 'default') {
            try {
              permission = await Notification.requestPermission()
            } catch {
              permission = 'denied'
            }
          }
          if (permission !== 'granted') {
            setNotifyNote(t('notify.blocked'))
            return
          }
          writeNotifyOn(true)
          setNotifyOn(true)
          announceNotifyChange()
          try {
            new Notification(t('notify.enableTitle'), { body: t('notify.enableBody'), tag: 'dsh-tower:enabled' })
          } catch {
            /* 权限刚授予也可能失败：不影响面板 */
          }
        }

        function toggleDensity() {
          const next = density === 'compact' ? 'comfortable' : 'compact'
          setDensity(next)
          try {
            window.localStorage.setItem(DENSITY_KEY, next)
          } catch {
            /* 不持久也不影响本轮 */
          }
        }

        const jobsExpanded = sectionOpen('jobs', jobs.length > 0)
        const schedulesExpanded = sectionOpen('schedules', schedules.length > 0)
        const recent = snapshot.recent || []
        const historyExpanded = sectionOpen('history', false)
        const auditExpanded = sectionOpen('audit', false)
        const reportExpanded = sectionOpen('report', false)
        const weeklyExpanded = sectionOpen('weekly', false)

        const loadReport = React.useCallback(async () => {
          setReport((prev) => Object.assign({}, prev, { loading: true, error: '' }))
          try {
            const response = await fetch(API + '?report=1&hours=24', { cache: 'no-store', headers: { accept: 'application/json' } })
            const data = await response.json().catch(() => null)
            if (!data || data.ok !== true) throw new Error((data && data.error) || 'HTTP ' + response.status)
            // 与上一次报告对比：只存计数，不存正文；口径固定为「在飞 / 待处置」。
            let delta = ''
            try {
              const counts = data.counts || {}
              const prevRaw = window.localStorage.getItem(REPORT_KEY)
              const prevCounts = prevRaw ? JSON.parse(prevRaw) : null
              if (prevCounts && Number.isFinite(Number(prevCounts.live))) {
                const diffLive = (Number(counts.live) || 0) - (Number(prevCounts.live) || 0)
                const prevAttention = Number(prevCounts.urgent || 0) + Number(prevCounts.waiting || 0)
                const diffAttention = (Number(counts.urgent) || 0) + (Number(counts.waiting) || 0) - prevAttention
                const signed = (value) => (value > 0 ? '+' + value : String(value))
                delta =
                  diffLive === 0 && diffAttention === 0
                    ? t('report.deltaSame')
                    : t('report.delta', { live: signed(diffLive), attention: signed(diffAttention) })
              } else {
                delta = t('report.first')
              }
              window.localStorage.setItem(
                REPORT_KEY,
                JSON.stringify({ live: counts.live || 0, urgent: counts.urgent || 0, waiting: counts.waiting || 0, at: Date.now() }),
              )
            } catch {
              delta = ''
            }
            const fresh = {
              markdown: String(data.markdown || ''),
              generatedAt: Number(data.generatedAt) || Date.now(),
            }
            // 报告成功生成过一次 → 上手第三步完成（只写本机一个布尔）
            setOnboard((prev) => {
              if (prev.report) return prev
              const next = Object.assign({}, prev, { report: true })
              writeOnboard(next)
              return next
            })
            setReport((prev) =>
              Object.assign({}, prev, {
                loading: false,
                loaded: true,
                markdown: fresh.markdown,
                generatedAt: fresh.generatedAt,
                windowHours: Number(data.windowHours) || 24,
                delta,
                error: '',
              }),
            )
            return fresh
          } catch (error) {
            setReport((prev) => Object.assign({}, prev, { loading: false, loaded: true, error: String(error && error.message ? error.message : error) }))
            return null
          }
        }, [])

        function shareReportHtml() {
          try {
            const link = document.createElement('a')
            link.href = API + '?report=1&format=html&hours=24'
            link.download = 'tower-report-' + new Date(report.generatedAt || Date.now()).toISOString().slice(0, 10) + '.html'
            document.body.appendChild(link)
            link.click()
            link.remove()
          } catch {
            /* 下载失败不影响面板 */
          }
        }

        async function downloadReport() {
          try {
            // 报告是「截至此刻」的快照：点下载时重新生成一份，不用展开时那一份旧的
            const fresh = await loadReport()
            const md = (fresh && fresh.markdown) || report.markdown || ''
            const at = (fresh && fresh.generatedAt) || report.generatedAt || Date.now()
            const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
            const url = URL.createObjectURL(blob)
            const link = document.createElement('a')
            link.href = url
            link.download = 'tower-report-' + new Date(at).toISOString().slice(0, 10) + '.md'
            document.body.appendChild(link)
            link.click()
            link.remove()
            window.setTimeout(() => URL.revokeObjectURL(url), 2000)
          } catch {
            /* 下载失败不影响面板 */
          }
        }

        async function copyReport() {
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              const fresh = await loadReport()
              navigator.clipboard.writeText((fresh && fresh.markdown) || report.markdown || '')
              setReport((prev) => Object.assign({}, prev, { copied: true }))
              window.setTimeout(() => setReport((prev) => Object.assign({}, prev, { copied: false })), 1400)
            }
          } catch {
            /* 复制失败不影响面板 */
          }
        }

        React.useEffect(() => {
          if (reportExpanded && !report.loaded && !report.loading) loadReport()
        }, [reportExpanded, report.loaded, report.loading, loadReport])

        const loadWeekly = React.useCallback(async () => {
          setWeekly((prev) => Object.assign({}, prev, { loading: true, error: '' }))
          try {
            const response = await fetch(API + '?weekly=1', { cache: 'no-store', headers: { accept: 'application/json' } })
            const data = await response.json().catch(() => null)
            if (!data || data.ok !== true) throw new Error((data && data.error) || 'HTTP ' + response.status)
            setWeekly((prev) =>
              Object.assign({}, prev, {
                loading: false,
                loaded: true,
                markdown: String(data.markdown || ''),
                generatedAt: Number(data.generatedAt) || Date.now(),
                error: '',
              }),
            )
          } catch (error) {
            setWeekly((prev) =>
              Object.assign({}, prev, {
                loading: false,
                loaded: true,
                error: String(error && error.message ? error.message : error),
              }),
            )
          }
        }, [])

        function shareWeeklyHtml() {
          try {
            const link = document.createElement('a')
            link.href = API + '?weekly=1&format=html'
            link.download = 'tower-weekly-' + new Date(weekly.generatedAt || Date.now()).toISOString().slice(0, 10) + '.html'
            document.body.appendChild(link)
            link.click()
            link.remove()
          } catch {
            /* 下载失败不影响面板 */
          }
        }

        async function downloadWeekly() {
          try {
            const response = await fetch(API + '?weekly=1', { cache: 'no-store', headers: { accept: 'application/json' } })
            const data = await response.json().catch(() => null)
            const md = (data && data.ok && String(data.markdown || '')) || weekly.markdown || ''
            const at = (data && Number(data.generatedAt)) || weekly.generatedAt || Date.now()
            if (data && data.ok) {
              setWeekly((prev) =>
                Object.assign({}, prev, { markdown: String(data.markdown || ''), generatedAt: Number(data.generatedAt) || prev.generatedAt, error: '' }),
              )
            }
            const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
            const url = URL.createObjectURL(blob)
            const link = document.createElement('a')
            link.href = url
            link.download = 'tower-weekly-' + new Date(at).toISOString().slice(0, 10) + '.md'
            document.body.appendChild(link)
            link.click()
            link.remove()
            window.setTimeout(() => URL.revokeObjectURL(url), 2000)
          } catch {
            /* 下载失败不影响面板 */
          }
        }

        async function copyWeekly() {
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              let md = weekly.markdown || ''
              try {
                const response = await fetch(API + '?weekly=1', { cache: 'no-store', headers: { accept: 'application/json' } })
                const data = await response.json().catch(() => null)
                if (data && data.ok && String(data.markdown || '')) md = String(data.markdown)
              } catch {
                /* 取不到新报告就复制已有的 */
              }
              navigator.clipboard.writeText(md)
              setWeekly((prev) => Object.assign({}, prev, { copied: true }))
              window.setTimeout(() => setWeekly((prev) => Object.assign({}, prev, { copied: false })), 1400)
            }
          } catch {
            /* 复制失败不影响面板 */
          }
        }

        React.useEffect(() => {
          if (weeklyExpanded && !weekly.loaded && !weekly.loading) loadWeekly()
        }, [weeklyExpanded, weekly.loaded, weekly.loading, loadWeekly])

        const loadAudit = React.useCallback(async (withVerify) => {
          setAudit((prev) => Object.assign({}, prev, { loading: true, error: '' }))
          try {
            const suffix = withVerify ? '?audit=1&verify=1' : '?audit=1'
            const response = await fetch(API + suffix, { cache: 'no-store', headers: { accept: 'application/json' } })
            const data = await response.json().catch(() => null)
            if (!data || data.ok !== true) throw new Error((data && data.error) || 'HTTP ' + response.status)
            setAudit({
              loading: false,
              loaded: true,
              enabled: Boolean(data.status && data.status.enabled),
              count: Number(data.status && data.status.count) || 0,
              path: String((data.status && data.status.path) || ''),
              verify: data.verify || null,
              error: '',
            })
          } catch (error) {
            setAudit((prev) => Object.assign({}, prev, { loading: false, loaded: true, error: String(error && error.message ? error.message : error) }))
          }
        }, [])

        async function toggleAudit() {
          setAudit((prev) => Object.assign({}, prev, { loading: true, error: '' }))
          try {
            const response = await fetch(API, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action: audit.enabled ? 'audit.disable' : 'audit.enable' }),
            })
            const data = await response.json().catch(() => null)
            if (!data || data.ok !== true) throw new Error((data && data.error) || 'HTTP ' + response.status)
            const status = data.result || {}
            setAudit({
              loading: false,
              loaded: true,
              enabled: Boolean(status.enabled),
              count: Number(status.count) || 0,
              path: String(status.path || ''),
              verify: null,
              error: '',
            })
          } catch (error) {
            setAudit((prev) => Object.assign({}, prev, { loading: false, error: String(error && error.message ? error.message : error) }))
          }
        }

        function exportAudit() {
          try {
            const link = document.createElement('a')
            link.href = API + '?audit=1&download=1'
            link.download = 'tower-audit.jsonl'
            document.body.appendChild(link)
            link.click()
            link.remove()
          } catch {
            /* 下载失败不影响面板 */
          }
        }

        React.useEffect(() => {
          if (auditExpanded && !audit.loaded && !audit.loading) loadAudit(false)
        }, [auditExpanded, audit.loaded, audit.loading, loadAudit])
        const closedExpanded = sectionOpen('closed', false)

        const loadHistory = React.useCallback(async () => {
          setHistory((prev) => Object.assign({}, prev, { loading: true, error: '' }))
          try {
            const response = await fetch(API + '?history=1&limit=20', {
              cache: 'no-store',
              headers: { accept: 'application/json' },
            })
            const data = await response.json().catch(() => null)
            if (!data || data.ok !== true) throw new Error((data && data.error) || 'HTTP ' + response.status)
            setHistory({
              loading: false,
              rows: Array.isArray(data.jobs) ? data.jobs : [],
              total: Number(data.total) || 0,
              scanned: Number(data.scanned) || 0,
              error: '',
              loaded: true,
            })
          } catch (error) {
            setHistory({
              loading: false,
              rows: [],
              total: 0,
              scanned: 0,
              error: String(error && error.message ? error.message : error),
              loaded: true,
            })
          }
        }, [])

        React.useEffect(() => {
          if (historyExpanded && !history.loaded && !history.loading) loadHistory()
        }, [historyExpanded, history.loaded, history.loading, loadHistory])

        const loadClosed = React.useCallback(async () => {
          setClosed((prev) => Object.assign({}, prev, { loading: true, error: '' }))
          try {
            const response = await fetch(API + '?closed=1&limit=8', {
              cache: 'no-store',
              headers: { accept: 'application/json' },
            })
            const data = await response.json().catch(() => null)
            if (!data || data.ok !== true) throw new Error((data && data.error) || 'HTTP ' + response.status)
            setClosed({ loading: false, rows: Array.isArray(data.closed) ? data.closed : [], error: '', loaded: true })
          } catch (error) {
            setClosed({
              loading: false,
              rows: [],
              error: String(error && error.message ? error.message : error),
              loaded: true,
            })
          }
        }, [])

        React.useEffect(() => {
          if (closedExpanded && !closed.loaded && !closed.loading) loadClosed()
        }, [closedExpanded, closed.loaded, closed.loading, loadClosed])

        const recentExpanded = sectionOpen('recent', false)
        const caps = snapshot.caps || null
        const missingCaps = caps ? Object.keys(caps).filter((key) => !caps[key]) : []
        const policyWarn = Array.isArray(snapshot.policyWarnings) ? snapshot.policyWarnings : []
        const degraded = missingCaps.length > 0 || policyWarn.length > 0
        const loading = snapshot.loading && !snapshot.at

        // ---- 值班自检：宿主能力位 / 事件流 / 审计 / 通知 / 提示音 / 策略 / 取数，一眼看出「为什么没提醒我」 ----
        const selfcheckExpanded = sectionOpen('selfcheck', degraded)
        const notifySupported = typeof Notification !== 'undefined'
        const notifyPermission = notifySupported ? Notification.permission : 'unsupported'
        const streamInfo = snapshot.stream && typeof snapshot.stream === 'object' ? snapshot.stream : null
        const streamLastAt = Number(streamInfo && streamInfo.lastAt) || 0
        const selfRows = [
          {
            key: 'caps',
            tone: missingCaps.length > 0 ? 'warn' : 'ok',
            label: t('selfcheck.caps'),
            value: !caps
              ? t('selfcheck.noCaps')
              : missingCaps.length > 0
                ? t('selfcheck.capsMissing', { names: missingCaps.map((key) => t('cap.' + key)).join(t('list.sep')) })
                : t('selfcheck.capsOk', { ok: Object.keys(caps).length, total: Object.keys(caps).length }),
          },
          {
            key: 'stream',
            tone: streamLastAt > 0 ? 'ok' : 'warn',
            label: t('selfcheck.stream'),
            value: streamLastAt > 0 ? t('selfcheck.streamOk', { when: formatElapsed(streamLastAt, now) }) : t('selfcheck.streamNone'),
          },
          {
            key: 'audit',
            tone: audit.error ? 'warn' : audit.loaded && audit.enabled ? 'ok' : 'none',
            label: t('selfcheck.audit'),
            value: audit.error
              ? t('selfcheck.pollErr', { err: audit.error })
              : audit.loaded
                ? audit.enabled
                  ? t('selfcheck.auditOn', { n: audit.count })
                  : t('selfcheck.auditOff')
                : '…',
          },
          {
            key: 'notify',
            tone: notifyOn && notifyPermission === 'granted' ? 'ok' : notifyPermission === 'denied' ? 'warn' : 'none',
            label: t('selfcheck.notify'),
            value:
              notifyPermission === 'denied'
                ? t('selfcheck.notifyBlocked')
                : notifyPermission === 'unsupported'
                  ? t('selfcheck.notifyUnsupported')
                  : notifyOn && notifyPermission === 'granted'
                    ? t('selfcheck.notifyOn')
                    : t('selfcheck.notifyOff'),
          },
          {
            key: 'sound',
            tone: soundOn ? 'ok' : 'none',
            label: t('selfcheck.sound'),
            value: soundOn ? t('selfcheck.soundOn') : t('selfcheck.soundOff'),
          },
          {
            key: 'policy',
            tone: policyWarn.length > 0 ? 'warn' : 'ok',
            label: t('selfcheck.policy'),
            value: policyWarn.length > 0 ? t('selfcheck.policyWarn', { n: policyWarn.length }) : t('selfcheck.policyOk'),
          },
          {
            key: 'poll',
            tone: snapshot.ok ? 'ok' : 'bad',
            label: t('selfcheck.poll'),
            value: snapshot.ok
              ? t('selfcheck.pollOk', { time: snapshot.at ? formatClock(snapshot.at) : '—' })
              : t('selfcheck.pollErr', { err: snapshot.error || '—' }),
          },
        ]
        const selfIssues = selfRows.filter((row) => row.tone === 'warn' || row.tone === 'bad').length

        React.useEffect(() => {
          if (selfcheckExpanded && !audit.loaded && !audit.loading) loadAudit(false)
        }, [selfcheckExpanded, audit.loaded, audit.loading, loadAudit])
        const banner = action.error || (!snapshot.ok && snapshot.error ? snapshot.error : '')

        const statItems = [
          { key: 'live', value: counts.live, color: T.text },
          { key: 'running', value: counts.running, color: T.ok },
          { key: 'urgent', value: counts.urgent, color: T.bad },
          { key: 'jobs', value: counts.jobsLive, color: T.text },
          { key: 'schedules', value: counts.schedules, color: T.text },
        ]

        const statNodes = []
        statItems.forEach((stat, index) => {
          if (index > 0) statNodes.push(h('span', { key: 'sep' + index, style: { color: T.faint } }, '·'))
          statNodes.push(
            h(
              'span',
              { key: stat.key, style: { display: 'inline-flex', alignItems: 'baseline', gap: 3, whiteSpace: 'nowrap' } },
              h(
                'span',
                {
                  className: 'twr-num',
                  style: { fontSize: 12, fontWeight: 600, color: stat.value > 0 ? stat.color : T.faint },
                },
                String(stat.value),
              ),
              h('span', { style: { color: T.faint } }, t('strip.' + stat.key)),
            ),
          )
        })

        // 键盘只在面板获得焦点时生效（不劫持输入框里的 j/k）
        function onKeyDown(event) {
          if (event.key === 'j' || event.key === 'ArrowDown') {
            if (flights.length === 0) return
            event.preventDefault()
            setCursor((value) => Math.min(flights.length - 1, value + 1))
            return
          }
          if (event.key === 'k' || event.key === 'ArrowUp') {
            if (flights.length === 0) return
            event.preventDefault()
            setCursor((value) => Math.max(0, value - 1))
            return
          }
          if (event.key === 'Enter' && cursor >= 0 && flights[cursor]) {
            event.preventDefault()
            openSession(flights[cursor].sessionId)
            return
          }
          if (event.key === 'Escape') setCursor(-1)
        }

        return h(
          React.Fragment,
          null,
          h('style', null, CSS),
          h(
            'div',
            {
              className: 'twr-root',
              'data-density': density,
              tabIndex: 0,
              onKeyDown,
              'aria-label': t('title'),
              style: {
                display: 'flex',
                flexDirection: 'column',
                height: '100%',
                minWidth: 0,
                minHeight: 0,
                overflow: 'hidden',
                fontSize: 12,
                color: T.text,
                background: T.sidebar,
              },
            },
            // 头部
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '9px 12px 7px',
                  borderBottom: '1px solid ' + T.border,
                },
              },
              h(Glyph, { size: 15 }),
              h('span', { style: { fontWeight: 600, fontSize: 12.5 } }, t('title')),
              h('span', { style: { color: T.faint, fontSize: 10 } }, t('head.sub')),
              h('span', { style: { flex: 1 } }),
              h(
                'button',
                {
                  type: 'button',
                  className: 'twr-btn twr-btn--ghost twr-mini',
                  title: notifyOn ? t('act.notifyOn') : t('act.notify'),
                  style: notifyOn ? { color: T.ok } : undefined,
                  onClick: toggleNotify,
                },
                notifyOn ? t('act.notifyOn') : t('act.notify'),
              ),
              notifyOn
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'twr-btn twr-btn--ghost twr-mini',
                      title: t('act.sound') + (soundOn ? ' · ' + t('sound.on') : ' · ' + t('sound.off')),
                      style: soundOn ? { color: T.ok } : undefined,
                      'aria-pressed': soundOn ? 'true' : 'false',
                      onClick: toggleSound,
                    },
                    '\u266a',
                  )
                : null,
              h(
                'button',
                {
                  type: 'button',
                  className: 'twr-btn twr-btn--ghost twr-mini',
                  title: t('act.density'),
                  onClick: toggleDensity,
                },
                density === 'compact' ? t('density.comfortable') : t('density.compact'),
              ),
              h(
                IconButton,
                {
                  title: t('head.refresh'),
                  spin: refreshing,
                  onClick: async () => {
                    setRefreshing(true)
                    await store.refresh()
                    window.setTimeout(() => setRefreshing(false), 400)
                  },
                },
                h('span', { style: { fontSize: 13, lineHeight: 1 } }, '↻'),
              ),
            ),
            // 状态行：作用域 + 一句话计数
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: 'wrap',
                  padding: '7px 12px',
                  borderBottom: '1px solid ' + T.border,
                  background: T.surface,
                },
              },
              showScope
                ? h(
                    'div',
                    { className: 'twr-scope' },
                    h(
                      'button',
                      { type: 'button', 'data-on': activeScope === 'all' ? '1' : '0', onClick: () => setScope('all') },
                      t('scope.all'),
                    ),
                    h(
                      'button',
                      { type: 'button', 'data-on': activeScope === 'mine' ? '1' : '0', onClick: () => setScope('mine') },
                      t('scope.mine'),
                    ),
                  )
                : null,
              showScope ? null : h('span', { style: { fontSize: 10.5, color: T.faint } }, t('scope.all')),
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', fontSize: 10.5, color: T.text2 } },
                statNodes,
              ),
            ),
            // 主体
            h(
              'div',
              { className: 'twr-scroll', style: { flex: 1, minHeight: 0, overflowY: 'auto', paddingBottom: 10 } },
              banner
                ? h(
                    'div',
                    {
                      className: 'twr-banner',
                      style: {
                        margin: '9px 12px 0',
                        color: action.error ? T.bad : T.warn,
                        background: 'color-mix(in srgb, ' + (action.error ? T.bad : T.warn) + ' 9%, transparent)',
                        border: '1px solid color-mix(in srgb, ' + (action.error ? T.bad : T.warn) + ' 26%, transparent)',
                      },
                    },
                    h('span', { style: { flex: 1, minWidth: 0 } }, banner),
                    action.error
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'twr-btn twr-btn--ghost',
                            style: { height: 18, padding: '0 6px' },
                            onClick: action.clear,
                          },
                          '×',
                        )
                      : h(
                          'button',
                          {
                            type: 'button',
                            className: 'twr-btn twr-btn--ghost',
                            style: { height: 18, padding: '0 6px' },
                            onClick: () => store.refresh(),
                          },
                          t('head.refresh'),
                        ),
                  )
                : null,

              // ⓪ 首次上手（三步卡片，做完或点「不再提示」后不再出现）
              onboardVisible
                ? h(OnboardingCard, {
                    t,
                    steps: { one: stepOneDone, two: stepTwoDone, three: stepThreeDone },
                    flightName: trialName,
                    canPrompt,
                    hasFlight: Boolean(trialFlight),
                    busy: trialBusy,
                    note: trialNote,
                    copied,
                    onTry: runTrial,
                    onCopy,
                    onDismiss: () => markOnboard({ dismissed: true }),
                  })
                : null,

              loading
                ? h('div', { style: { padding: '14px 12px' } }, h(Skeleton, null))
                : null,

              // ① 需要你（全部被收起时区块仍在，否则「已收起 N · 恢复」入口会跟着消失——0.12.16 真机逮到过）
              attention.length > 0 || hiddenCount > 0
                ? h(
                    Section,
                    {
                      title: t('section.attention'),
                      count: attention.length,
                      kind: 'attention',
                      trailing:
                        hiddenCount > 0
                          ? h(
                              'button',
                              {
                                type: 'button',
                                className: 'twr-btn twr-btn--ghost',
                                style: { height: 18, padding: '0 6px', fontSize: 10 },
                                title: t('snooze.hiddenHint'),
                                onClick: restoreSnoozed,
                              },
                              t('snooze.hidden', { n: hiddenCount }),
                            )
                          : null,
                    },
                    // 同会话多条合并：默认只露第一条，其余折在「同一会话还有 N 条」后面，不刷屏
                    attention.length === 0
                      ? h('div', { style: { fontSize: 10.5, lineHeight: 1.5, color: T.faint, padding: '2px 1px' } }, t('empty.attention'))
                      : groupAttention(attention).map((group) => {
                      const open = Boolean(groupOpen[group.sessionId])
                      const rest = group.items.length - 1
                      const shownItems = open || rest <= 0 ? group.items : group.items.slice(0, 1)
                      return h(
                        React.Fragment,
                        { key: 'ag:' + group.sessionId },
                        shownItems.map((item, index) =>
                          h(AttentionItem, {
                            key: attentionKey(item) + ':' + index,
                            item,
                            now,
                            action,
                            onOpen: openSession,
                            onSnooze: snoozeItem,
                            onIgnore: ignoreItem,
                            onMute: muteItem,
                            onTakenOver: () => markOnboard({ takeover: true }),
                            goal: goalBySession[item.sessionId],
                            armed,
                            requestConfirm,
                            canPrompt: Boolean(snapshot.caps && snapshot.caps.prompt),
                          }),
                        ),
                        rest > 0
                          ? h(
                              'button',
                              {
                                type: 'button',
                                className: 'twr-btn twr-btn--ghost twr-more',
                                onClick: () => setGroupOpen((prev) => Object.assign({}, prev, { [group.sessionId]: !open })),
                              },
                              open ? t('attention.less') : t('attention.more', { n: rest }),
                            )
                          : null,
                      )
                    }),
                  )
                : null,

              // ② 航班
              h(
                Section,
                {
                  title: t('section.flights'),
                  count: shownFlights.length,
                  kind: 'flights',
                  trailing:
                    flights.length > 1
                      ? h('span', { style: { fontSize: 9.5, color: T.faint, whiteSpace: 'nowrap' } }, t('hint.keys'))
                      : null,
                },
                flights.length === 0
                  ? loading
                    ? null
                    : onboardVisible
                      ? null
                      : h(EmptyGuide, { t, onCopy, copied })
                  : h(
                      'div',
                      null,
                      flights.length > 1
                        ? h(
                            'div',
                            { className: 'twr-search' },
                            h('input', {
                              type: 'search',
                              value: view.query || '',
                              placeholder: t('search.placeholder'),
                              'aria-label': t('search.placeholder'),
                              onChange: (event) => updateView({ query: event.target.value }),
                              onKeyDown: (event) => {
                                if (event.key === 'Escape') updateView({ query: '' })
                              },
                            }),
                            String(view.query || '').length > 0
                              ? h(
                                  'button',
                                  {
                                    type: 'button',
                                    className: 'twr-search__clear',
                                    title: t('search.clear'),
                                    onClick: () => updateView({ query: '' }),
                                  },
                                  '\u00d7',
                                )
                              : null,
                          )
                        : null,
                      h(
                        'div',
                        { className: 'twr-viewbar' },
                        ['attention', 'recent', 'name'].map((mode) =>
                          h(
                            'button',
                            {
                              key: mode,
                              type: 'button',
                              'data-on': view.sort === mode ? '1' : '0',
                              onClick: () => updateView({ sort: mode }),
                            },
                            t('sort.' + mode),
                          ),
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            'data-on': view.onlyAttention ? '1' : '0',
                            onClick: () => updateView({ onlyAttention: !view.onlyAttention }),
                          },
                          t('sort.onlyAttention'),
                        ),
                      ),
                      flights.length > 1
                        ? h(
                            'div',
                            { className: 'twr-batch' },
                            flights.some((flight) => flight.goal && flight.goal.phase === 'active')
                              ? h(
                                  'button',
                                  {
                                    type: 'button',
                                    'data-on': armed === 'batch:pause' ? '1' : '0',
                                    disabled: batchBusy.length > 0,
                                    onClick: () => requestConfirm('batch:pause', () => runBatch('pause')),
                                  },
                                  armed === 'batch:pause' ? t('batch.confirm.pause') : t('batch.pause'),
                                )
                              : null,
                            flights.some((flight) => flight.goal && flight.goal.phase === 'paused')
                              ? h(
                                  'button',
                                  {
                                    type: 'button',
                                    'data-on': armed === 'batch:resume' ? '1' : '0',
                                    disabled: batchBusy.length > 0,
                                    onClick: () => requestConfirm('batch:resume', () => runBatch('resume')),
                                  },
                                  armed === 'batch:resume' ? t('batch.confirm.resume') : t('batch.resume'),
                                )
                              : null,
                            batchNote.length > 0
                              ? h('span', { className: 'twr-batch__note' }, batchNote)
                              : null,
                          )
                        : null,
                      shownFlights.length === 0
                        ? h('div', { style: { fontSize: 10.5, lineHeight: 1.6, color: T.faint, padding: '2px 1px' } }, t('search.none'))
                        : h('div', { className: 'twr-grid' }, flightNodes),
                    ),
                flights.length > 0 && !flights.some((flight) => flight.goal)
                  ? h('div', { style: { fontSize: 10, lineHeight: 1.6, color: T.faint } }, t('flights.hint.goal'))
                  : null,
              ),

              // ③ 后台
              h(
                Section,
                {
                  title: t('section.jobs'),
                  count: jobs.length,
                  kind: 'jobs',
                  trailing:
                    jobs.length > 0
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'twr-plus',
                            title: jobsExpanded ? t('act.collapse') : t('act.expand'),
                            onClick: () => toggleSection('jobs', jobs.length > 0),
                          },
                          jobsExpanded ? '−' : '+',
                        )
                      : null,
                },
                jobs.length === 0
                  ? h(EmptyLine, null, t('empty.jobs'))
                  : jobsExpanded
                    ? jobs.map((row) =>
                        h(
                          'div',
                          {
                            key: row.job.id,
                            style: {
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 3,
                              padding: '6px 9px',
                              border: '1px solid ' + T.border,
                              borderRadius: 8,
                              background: T.surface,
                              minWidth: 0,
                            },
                          },
                          h(
                            'div',
                            { style: { display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 } },
                            h(Chip, { color: jobColor(row.job.status) }, jobStatusLabel(t, row.job.status)),
                            h(
                              'span',
                              { className: 'twr-ellipsis', style: { fontSize: 11, color: T.text, minWidth: 0 } },
                              row.job.label,
                            ),
                            h('span', { style: { flex: 1 } }),
                            h('span', { className: 'twr-num', style: { fontSize: 10, color: T.faint } }, formatBytes(row.job.outputBytes)),
                          ),
                          h(
                            'div',
                            { style: { display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, color: T.text2, minWidth: 0 } },
                            h('span', { style: { color: T.faint, whiteSpace: 'nowrap' } }, row.flight.cwdName),
                            h('span', { className: 'twr-num', style: { color: T.faint } }, '·'),
                            h(
                              'span',
                              { className: 'twr-num', style: { whiteSpace: 'nowrap' } },
                              row.job.status === 'running'
                                ? formatElapsed(row.job.startedAt, now)
                                : formatElapsed(row.job.startedAt, row.job.finishedAt || now),
                            ),
                            row.job.progress ? h('span', { className: 'twr-ellipsis', style: { minWidth: 0 } }, '· ' + row.job.progress) : null,
                            h('span', { style: { flex: 1 } }),
                            h(
                              Button,
                              {
                                tone: row.job.status === 'failed' ? 'danger' : 'ghost',
                                onClick: () => toggleLog(row),
                              },
                              t('job.log'),
                            ),
                            row.job.status === 'failed' && canPrompt
                              ? h(JobTakeover, { job: row.job, sessionId: row.flight.sessionId, action })
                              : null,
                            row.job.status === 'running' || row.job.status === 'stopping'
                              ? h(
                                  Button,
                                  {
                                    tone: 'danger',
                                    disabled: action.pending === 'kill:' + row.job.id,
                                    onClick: () =>
                                      action.run('kill:' + row.job.id, {
                                        action: 'job.kill',
                                        jobId: row.job.id,
                                        sessionId: row.flight.sessionId,
                                      }),
                                  },
                                  t('act.kill'),
                                )
                              : null,
                          ),
                          row.job.detail
                            ? h(
                                'div',
                                {
                                  className: 'twr-ellipsis',
                                  style: { fontSize: 10, color: row.job.status === 'failed' ? T.bad : T.faint },
                                },
                                row.job.detail,
                              )
                            : null,
                          logs[row.job.id] && logs[row.job.id].open
                            ? h(JobLog, { log: logs[row.job.id], t })
                            : null,
                        ),
                      )
                    : null,
              ),

              // ④ 定时
              h(
                Section,
                {
                  title: t('section.schedules'),
                  count: schedules.length,
                  kind: 'schedules',
                  trailing:
                    schedules.length > 0
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'twr-plus',
                            title: schedulesExpanded ? t('act.collapse') : t('act.expand'),
                            onClick: () => toggleSection('schedules', schedules.length > 0),
                          },
                          schedulesExpanded ? '−' : '+',
                        )
                      : null,
                },
                schedules.length === 0
                  ? h(EmptyLine, null, t('empty.schedules'))
                  : schedulesExpanded
                    ? schedules.map((entry) =>
                        h(
                          'div',
                          {
                            key: entry.id,
                            style: {
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              padding: '5px 9px',
                              border: '1px solid ' + T.border,
                              borderRadius: 8,
                              background: T.surface,
                              minWidth: 0,
                            },
                          },
                          h(Chip, { color: entry.status === 'active' ? T.ok : T.warn }, t('sched.' + entry.status)),
                          h('span', { className: 'twr-ellipsis', style: { fontSize: 11, color: T.text, minWidth: 0 } }, entry.title),
                          h('span', { style: { flex: 1 } }),
                          h(
                            'span',
                            { className: 'twr-num', style: { fontSize: 10, color: T.faint, whiteSpace: 'nowrap' } },
                            entry.scheduledAt ? formatAhead(entry.scheduledAt, now, t) : t('sched.target.session'),
                          ),
                          h(
                            Button,
                            {
                              disabled: action.pending === 'schedule:' + entry.id,
                              onClick: () =>
                                action.run('schedule:' + entry.id, { action: 'schedule.run', scheduleId: entry.id }),
                            },
                            t('act.runNow'),
                          ),
                        ),
                      )
                    : null,
              ),
            ),

            // ④.5 审计（L4 起点：本地哈希链，默认关闭）
            h(
              Section,
              {
                title: t('section.audit'),
                count: audit.enabled ? audit.count : 0,
                kind: 'attention',
                trailing: h(
                  'button',
                  {
                    type: 'button',
                    className: 'twr-plus',
                    title: auditExpanded ? t('act.collapse') : t('act.expand'),
                    onClick: () => toggleSection('audit', false),
                  },
                  auditExpanded ? '−' : '+',
                ),
              },
              auditExpanded
                ? audit.loading && !audit.loaded
                  ? h('div', { style: { padding: '2px 0' } }, h(Skeleton, null))
                  : h(
                      'div',
                      { style: { display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 } },
                      h(
                        'div',
                        { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, minWidth: 0 } },
                        h(Chip, { color: audit.enabled ? T.ok : T.idle }, audit.enabled ? t('audit.on') : t('audit.off')),
                        h('span', { className: 'twr-num', style: { color: T.faint } }, t('audit.count', { n: audit.count })),
                        h('span', { style: { flex: 1 } }),
                        h(Button, { tone: audit.enabled ? 'danger' : 'accent', onClick: toggleAudit }, audit.enabled ? t('audit.disable') : t('audit.enable')),
                        h(Button, { tone: 'ghost', disabled: audit.count === 0, onClick: exportAudit }, t('audit.export')),
                        h(Button, { tone: 'ghost', disabled: audit.count === 0, onClick: () => loadAudit(true) }, t('audit.verify')),
                      ),
                      audit.verify
                        ? h(
                            'div',
                            {
                              style: {
                                fontSize: 10,
                                lineHeight: 1.5,
                                color: audit.verify.ok ? T.ok : T.bad,
                              },
                            },
                            audit.verify.ok
                              ? t('audit.ok', { n: audit.verify.count })
                              : t('audit.broken', { n: audit.verify.at, why: audit.verify.reason }),
                          )
                        : null,
                      audit.error
                        ? h('div', { style: { fontSize: 10, color: T.bad } }, t('audit.failed') + t('punct.colon') + audit.error)
                        : null,
                      h('div', { style: { fontSize: 9, color: T.faint, wordBreak: 'break-all' } }, audit.path || ''),
                      h('div', { style: { fontSize: 9.5, color: T.faint, lineHeight: 1.5 } }, t('audit.note')),
                      h(
                        'div',
                        { style: { fontSize: 9.5, color: T.faint, lineHeight: 1.5, marginTop: 2 } },
                        t('policy.line', {
                          idle: (snapshot.policy && snapshot.policy.idleMinutes) || 20,
                          hours: (snapshot.policy && snapshot.policy.historyHours) || 24,
                          auto:
                            snapshot.policy && snapshot.policy.autoPauseEnabled
                              ? t('policy.autoOn', { n: snapshot.policy.autoPauseAfterMinutes })
                              : t('policy.autoOff'),
                        }),
                      ),
                      h('div', { style: { fontSize: 9, color: T.faint, lineHeight: 1.5 } }, t('policy.path')),
                    )
                : null,
            ),

            // ⑤ 作业历史（持久化日志复算，最近 24h）
            h(
              Section,
              {
                title: t('section.history'),
                count: history.rows.length,
                kind: 'jobs',
                trailing: h(
                  'button',
                  {
                    type: 'button',
                    className: 'twr-plus',
                    title: historyExpanded ? t('act.collapse') : t('act.expand'),
                    onClick: () => toggleSection('history', false),
                  },
                  historyExpanded ? '−' : '+',
                ),
              },
              historyExpanded
                ? history.loading
                  ? h('div', { style: { padding: '2px 0' } }, h(Skeleton, null))
                  : history.error
                    ? h('div', { style: { fontSize: 10.5, color: T.bad, lineHeight: 1.5 } }, t('history.failed') + t('punct.colon') + history.error)
                    : history.rows.length === 0
                      ? h(EmptyLine, null, t('history.empty'))
                      : history.rows.map((row) =>
                          h(
                            'div',
                            {
                              key: row.jobId || row.sessionId + ':' + row.finishedAt,
                              style: {
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 3,
                                padding: '6px 9px',
                                border: '1px solid ' + T.border,
                                borderRadius: 8,
                                background: T.surface,
                                minWidth: 0,
                              },
                            },
                            h(
                              'div',
                              { style: { display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 } },
                              h(Chip, { color: jobColor(row.status) }, jobStatusLabel(t, row.status)),
                              h(
                                'span',
                                { className: 'twr-ellipsis', style: { fontSize: 11, color: T.text, minWidth: 0 } },
                                row.label || row.jobId || '—',
                              ),
                              h('span', { style: { flex: 1 } }),
                              h(
                                'span',
                                { className: 'twr-num', style: { fontSize: 9.5, color: T.faint, whiteSpace: 'nowrap' } },
                                row.finishedAt ? formatClock(row.finishedAt) : '',
                              ),
                            ),
                            h(
                              'div',
                              { style: { display: 'flex', alignItems: 'center', gap: 5, fontSize: 9.5, color: T.faint, minWidth: 0 } },
                              h('span', { style: { whiteSpace: 'nowrap' } }, row.cwdName),
                              row.durationMs ? h('span', { className: 'twr-num' }, '· ' + formatElapsed(0, row.durationMs)) : null,
                              row.detail
                                ? h(
                                    'span',
                                    { className: 'twr-ellipsis', style: { color: row.status === 'failed' ? T.bad : T.faint, minWidth: 0 } },
                                    '· ' + row.detail,
                                  )
                                : null,
                            ),
                          ),
                        )
                : null,
              historyExpanded
                ? h(
                    'div',
                    { style: { fontSize: 9.5, color: T.faint, paddingTop: 2 } },
                    t('history.note', { n: history.scanned }) +
                      (history.total > history.rows.length ? ' · ' + t('history.total', { n: history.total }) : ''),
                  )
                : null,
            ),

            // ⑤ 最近处置（本次运行内的动作账）
            recent.length > 0
              ? h(
                  Section,
                  {
                    title: t('section.recent'),
                    count: recent.length,
                    kind: 'recent',
                    trailing: h(
                      'button',
                      {
                        type: 'button',
                        className: 'twr-plus',
                        title: recentExpanded ? t('act.collapse') : t('act.expand'),
                        onClick: () => toggleSection('recent', false),
                      },
                      recentExpanded ? '−' : '+',
                    ),
                  },
                  recentExpanded
                    ? recent.map((entry, index) =>
                        h(
                          'div',
                          {
                            key: String(entry.at) + ':' + index,
                            style: {
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              fontSize: 10.5,
                              color: T.text2,
                              minWidth: 0,
                            },
                          },
                          h(
                            'span',
                            { className: 'twr-num', style: { color: T.faint, whiteSpace: 'nowrap' } },
                            formatClock(entry.at),
                          ),
                          h('span', { style: { whiteSpace: 'nowrap' } }, t('verb.' + entry.verb)),
                          h(
                            'span',
                            { className: 'twr-ellipsis', style: { color: T.text, minWidth: 0 } },
                            entry.label || '—',
                          ),
                          h('span', { style: { flex: 1 } }),
                          entry.outcome && entry.outcome !== 'ok' && entry.outcome !== 'requested'
                            ? h(Chip, { color: T.warn }, String(entry.outcome))
                            : null,
                        ),
                      )
                    : null,
                  recentExpanded
                    ? h('div', { style: { fontSize: 9.5, color: T.faint, paddingTop: 2 } }, t('recent.note'))
                    : h(EmptyLine, null, t('recent.note')),
                )
              : null,
            // 降级明细（只在用户点开时展开）
            capsOpen && degraded
              ? h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 5,
                      padding: '7px 12px',
                      borderTop: '1px solid ' + T.border,
                      background: 'color-mix(in srgb, ' + T.warn + ' 6%, transparent)',
                    },
                  },
                  missingCaps.map((key) =>
                    h(Chip, { key, color: T.warn }, t('caps.unavailable', { name: t('cap.' + key) })),
                  ),
                  h('div', { style: { fontSize: 9.5, lineHeight: 1.5, color: T.faint, width: '100%' } }, t('caps.hint')),
                )
              : null,
            // ⑥ 已收场（关掉的会话，只读复算最后目标）
            h(
              Section,
              {
                title: t('section.closed'),
                count: closed.rows.length || 0,
                kind: 'recent',
                trailing: h(
                  'button',
                  {
                    type: 'button',
                    className: 'twr-plus',
                    title: closedExpanded ? t('act.collapse') : t('act.expand'),
                    onClick: () => toggleSection('closed', false),
                  },
                  closedExpanded ? '−' : '+',
                ),
              },
              closedExpanded
                ? closed.loading
                  ? h('div', { style: { padding: '2px 0' } }, h(Skeleton, null))
                  : closed.error
                    ? h('div', { style: { fontSize: 10.5, color: T.bad, lineHeight: 1.5 } }, t('closed.failed') + t('punct.colon') + closed.error)
                    : closed.rows.length === 0
                      ? h(EmptyLine, null, t('closed.empty'))
                      : closed.rows.map((row) =>
                          h(
                            'div',
                            {
                              key: row.sessionId,
                              style: {
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 4,
                                padding: '7px 9px',
                                border: '1px solid ' + T.border,
                                borderRadius: 8,
                                background: T.surface,
                                minWidth: 0,
                                opacity: 0.92,
                              },
                            },
                            h(
                              'div',
                              { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
                              h(StatusDot, { color: phaseColor(row.goal.phase), live: false }),
                              h(
                                'span',
                                { className: 'twr-ellipsis', style: { fontSize: 11.5, fontWeight: 600, minWidth: 0 } },
                                row.cwdName,
                              ),
                              h(Chip, { color: phaseColor(row.goal.phase) }, t('phase.' + row.goal.phase)),
                              h('span', { style: { flex: 1 } }),
                              h(
                                'span',
                                { className: 'twr-num', style: { fontSize: 9.5, color: T.faint, whiteSpace: 'nowrap' } },
                                row.goal.updatedAt ? formatClock(row.goal.updatedAt) : '',
                              ),
                            ),
                            h(
                              'div',
                              { className: 'twr-clamp2', style: { fontSize: 11, lineHeight: 1.5, color: T.text2 } },
                              row.goal.objective,
                            ),
                            h(
                              'div',
                              { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 9.5, color: T.faint } },
                              h(
                                'span',
                                { className: 'twr-num' },
                                t('flight.rounds', { n: row.goal.roundsStarted, max: row.goal.maxGoalRounds || '∞' }),
                              ),
                              row.goal.blockedMessage
                                ? h('span', { className: 'twr-ellipsis', style: { color: T.bad, minWidth: 0 } }, row.goal.blockedMessage)
                                : null,
                              h('span', { style: { flex: 1 } }),
                              h(Button, { tone: 'ghost', onClick: () => openSession(row.sessionId) }, t('act.reopen')),
                            ),
                          ),
                        )
                : null,
              closedExpanded ? h('div', { style: { fontSize: 9.5, color: T.faint, paddingTop: 2 } }, t('closed.note')) : null,
            ),

            // ⑦ 值守报告（L3：可交接的一页）
            h(
              Section,
              {
                title: t('section.report'),
                count: 0,
                kind: 'schedules',
                trailing: h(
                  'button',
                  {
                    type: 'button',
                    className: 'twr-plus',
                    title: reportExpanded ? t('act.collapse') : t('act.expand'),
                    onClick: () => toggleSection('report', false),
                  },
                  reportExpanded ? '−' : '+',
                ),
              },
              reportExpanded
                ? report.loading && !report.loaded
                  ? h('div', { style: { padding: '2px 0' } }, h(Skeleton, null))
                  : report.error
                    ? h('div', { style: { fontSize: 10.5, color: T.bad, lineHeight: 1.5 } }, t('report.failed') + t('punct.colon') + report.error)
                    : h(
                        'div',
                        { style: { display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 } },
                        h(
                          'div',
                          { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: T.faint, flexWrap: 'wrap' } },
                          h('span', { className: 'twr-num' }, t('report.window', { n: report.windowHours })),
                          h('span', { className: 'twr-num' }, report.generatedAt ? formatClock(report.generatedAt) : ''),
                          h('span', { style: { flex: 1 } }),
                          h(
                            Button,
                            {
                              tone: 'ghost',
                              onClick: () => {
                                const opening = !report.showPreview
                                setReport((prev) => Object.assign({}, prev, { showPreview: opening }))
                                if (opening) loadReport()
                              },
                            },
                            report.showPreview ? t('report.hidePreview') : t('report.preview'),
                          ),
                          h(Button, { tone: 'ghost', onClick: copyReport }, report.copied ? t('report.copied') : t('report.copy')),
                          h(Button, { tone: 'ghost', onClick: shareReportHtml }, t('report.shareHtml')),
                          h(Button, { tone: 'accent', onClick: downloadReport }, t('report.download')),
                        ),
                        report.showPreview
                          ? h(
                              'div',
                              {
                                className: 'twr-md',
                                style: {
                                  maxHeight: 300,
                                  overflowY: 'auto',
                                  padding: '9px 10px',
                                  borderRadius: 8,
                                  border: '1px solid ' + T.border,
                                  background: T.surface,
                                },
                              },
                              renderReportMarkdown(report.markdown),
                            )
                          : null,
                        report.delta
                          ? h('div', { style: { fontSize: 9.5, color: T.text2, lineHeight: 1.5 } }, report.delta)
                          : null,
                        h('div', { style: { fontSize: 9.5, color: T.faint, lineHeight: 1.5 } }, t('report.note')),
                      )
                : null,
            ),

            // ⑦b 本周小结（最近 7 天：放行了什么、什么卡最久）
            h(
              Section,
              {
                title: t('section.weekly'),
                count: 0,
                kind: 'schedules',
                trailing: h(
                  'button',
                  {
                    type: 'button',
                    className: 'twr-plus',
                    title: weeklyExpanded ? t('act.collapse') : t('act.expand'),
                    onClick: () => toggleSection('weekly', false),
                  },
                  weeklyExpanded ? '−' : '+',
                ),
              },
              weeklyExpanded
                ? weekly.loading && !weekly.loaded
                  ? h('div', { style: { padding: '2px 0' } }, h(Skeleton, null))
                  : weekly.error
                    ? h('div', { style: { fontSize: 10.5, color: T.bad, lineHeight: 1.5 } }, t('weekly.failed') + t('punct.colon') + weekly.error)
                    : h(
                        'div',
                        { style: { display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 } },
                        h(
                          'div',
                          { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: T.faint, flexWrap: 'wrap' } },
                          h('span', { className: 'twr-num' }, t('weekly.window')),
                          h('span', { className: 'twr-num' }, weekly.generatedAt ? formatClock(weekly.generatedAt) : ''),
                          h('span', { style: { flex: 1 } }),
                          h(
                            Button,
                            {
                              tone: 'ghost',
                              onClick: () => setWeekly((prev) => Object.assign({}, prev, { showPreview: !prev.showPreview })),
                            },
                            weekly.showPreview ? t('weekly.hidePreview') : t('weekly.preview'),
                          ),
                          h(Button, { tone: 'ghost', onClick: copyWeekly }, weekly.copied ? t('weekly.copied') : t('weekly.copy')),
                          h(Button, { tone: 'ghost', onClick: shareWeeklyHtml }, t('weekly.shareHtml')),
                          h(Button, { tone: 'accent', onClick: downloadWeekly }, t('weekly.download')),
                        ),
                        weekly.showPreview
                          ? h(
                              'div',
                              {
                                className: 'twr-md',
                                style: {
                                  maxHeight: 300,
                                  overflowY: 'auto',
                                  padding: '9px 10px',
                                  borderRadius: 8,
                                  border: '1px solid ' + T.border,
                                  background: T.surface,
                                },
                              },
                              renderReportMarkdown(weekly.markdown),
                            )
                          : null,
                        h('div', { style: { fontSize: 9.5, color: T.faint, lineHeight: 1.5 } }, t('weekly.note')),
                      )
                : null,
            ),

            // ⑧ 值班自检：只看本机状态；出问题时先看这里
            h(
              Section,
              {
                title: t('section.selfcheck'),
                count: selfIssues,
                kind: 'recent',
                trailing: h(
                  'button',
                  {
                    type: 'button',
                    className: 'twr-plus',
                    title: selfcheckExpanded ? t('act.collapse') : t('act.expand'),
                    onClick: () => toggleSection('selfcheck', degraded),
                  },
                  selfcheckExpanded ? '−' : '+',
                ),
              },
              selfcheckExpanded
                ? h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                    selfRows.map((row) =>
                      h(
                        'div',
                        { key: row.key, style: { display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 10.5, lineHeight: 1.5 } },
                        h('span', {
                          style: {
                            width: 6,
                            height: 6,
                            borderRadius: 999,
                            flex: '0 0 auto',
                            marginTop: 5,
                            background: row.tone === 'ok' ? T.ok : row.tone === 'bad' ? T.bad : row.tone === 'warn' ? T.warn : T.border,
                          },
                        }),
                        h('span', { style: { color: T.text2, minWidth: 62, flex: '0 0 auto' } }, row.label),
                        h('span', { style: { color: row.tone === 'bad' ? T.bad : row.tone === 'warn' ? T.warn : T.muted, minWidth: 0, wordBreak: 'break-word' } }, row.value),
                      ),
                    ),
                    h('div', { style: { fontSize: 9.5, color: T.faint, lineHeight: 1.5 } }, t('selfcheck.note')),
                  )
                : null,
            ),

            // 页脚
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 12px',
                  borderTop: '1px solid ' + T.border,
                  fontSize: 9.5,
                  color: T.faint,
                },
              },
              h(
                'span',
                { className: 'twr-ellipsis', style: { flex: 1, color: notifyNote ? T.warn : T.faint } },
                notifyNote || (snapshot.version ? 'v' + snapshot.version + ' · ' : '') + t('foot.note'),
              ),
              degraded
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'twr-btn twr-btn--ghost twr-mini',
                      style: { height: 16, padding: '0 5px', color: T.warn },
                      title: t('caps.hint'),
                      onClick: () => setCapsOpen(!capsOpen),
                    },
                    policyWarn.length > 0 ? t('caps.policyWarn') : t('caps.degraded', { n: missingCaps.length }),
                  )
                : h('span', {
                    title: t('caps.ok'),
                    style: { width: 6, height: 6, borderRadius: 999, background: T.ok, opacity: 0.7, flex: '0 0 auto' },
                  }),
              h('span', { className: 'twr-num', style: { whiteSpace: 'nowrap' } }, snapshot.at ? formatClock(snapshot.at) : '—'),
            ),
          ),
        )
      }
    

      /**
       * 渲染边界：面板内部任何异常都收敛成一句可读错误 + 重试，
       * 绝不让右栏变成白屏（白屏会让用户以为整个宿主坏了）。
       */
      class PanelBoundary extends React.Component {
        constructor(props) {
          super(props)
          this.state = { error: '' }
        }

        static getDerivedStateFromError(error) {
          return { error: String(error && error.message ? error.message : error) }
        }

        componentDidCatch(error) {
          try {
            console.warn('[tower] 面板渲染异常：', error)
          } catch {
            /* 控制台不可用也不影响兜底 */
          }
        }

        render() {
          if (!this.state.error) return this.props.children
          return h(
            'div',
            {
              className: 'twr-root',
              style: {
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: '16px 14px',
                fontSize: 12,
                color: T.text,
                background: T.sidebar,
                height: '100%',
              },
            },
            h('style', null, CSS),
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 6, color: T.warn } },
              h(Glyph, { size: 15 }),
              h('span', { style: { fontWeight: 600 } }, t('crash.title')),
            ),
            h('div', { style: { fontSize: 11, lineHeight: 1.6, color: T.muted } }, t('crash.body')),
            h('div', { style: { fontSize: 10.5, fontFamily: T.mono, color: T.faint, wordBreak: 'break-word' } }, this.state.error),
            h(
              'div',
              { style: { display: 'flex', gap: 6, marginTop: 2 } },
              h(
                Button,
                { onClick: () => this.setState({ error: '' }) },
                t('crash.retry'),
              ),
              h(Button, { tone: 'ghost', onClick: () => openSession() }, t('act.open')),
            ),
          )
        }
      }

      return function TowerPanel(props) {
        return h(PanelBoundary, null, h(PanelBody, props))
      }
    }
    // #endregion
    /** 标题 seat：chip 上的实时文案（带待处置计数）。 */
    function makeTitle(t, store) {
      return function TowerTitle() {
        const [snapshot, setSnapshot] = React.useState(store.get())
        React.useEffect(() => {
          return store.subscribe(() => setSnapshot(store.get()))
        }, [])
        const urgent = snapshot.counts.urgent || 0
        return h(
          React.Fragment,
          null,
          h('style', null, CSS),
          h(
            'span',
            { style: { display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 } },
            h(Glyph, { size: 12 }),
            h('span', { className: 'twr-ellipsis' }, t('title')),
            urgent > 0 ? h('span', { className: 'twr-entry__badge' }, String(urgent)) : null,
          ),
        )
      }
    }

    /** 输入框工具栏入口：常驻入口 + 待处置角标。 */
    function makeEntry(t, store, openPanel, ctx) {
      return function TowerEntryButton() {
        const [snapshot, setSnapshot] = React.useState(store.get())
        const [notifyOn, setNotifyOn] = React.useState(readNotifyOn)

        React.useEffect(() => {
          const sync = () => setNotifyOn(readNotifyOn())
          const unsubscribe = store.subscribe(() => setSnapshot(store.get()))
          window.addEventListener('dsh-tower:notify', sync)
          window.addEventListener('storage', sync)
          return () => {
            unsubscribe()
            window.removeEventListener('dsh-tower:notify', sync)
            window.removeEventListener('storage', sync)
          }
        }, [])

        // 通知引擎：入口按钮常驻，因此面板关着也能提醒。
        React.useEffect(() => {
          if (!notifyOn) return
          if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
          if (typeof document !== 'undefined' && typeof document.hasFocus === 'function' && document.hasFocus()) return
          const now = Date.now()
          // 降噪口径与面板一致：被静音 / 忽略 / 稍后的条目不弹通知
          const audible = audibleAttention(snapshot.attention, now)
          const seen = pruneSeen(readNotified(), snapshot.attention)
          const fresh = notificationCandidates(audible, seen, now, !snapshot.policy || snapshot.policy.notifyOnlyUrgent !== false)
          if (fresh.length === 0) return
          for (const row of fresh) {
            if (notifiedNow.has(row.key)) continue
            try {
              const note = new Notification(t('notify.title', { what: row.item.title || row.item.code }), {
                body: t('notify.body', { where: row.item.label || '', detail: row.item.detail || '' }),
                tag: 'dsh-tower:' + row.key,
              })
              note.onclick = () => {
                try {
                  window.focus()
                } catch {
                  /* 聚焦失败不阻塞跳转 */
                }
                openPanel()
                openSessionById(ctx, row.item.sessionId)
              }
              notifiedNow.add(row.key)
              seen[row.key] = row.next || { at: Date.now(), count: 1 }
              if (readSound()) playChime(row.item.level)
            } catch {
              /* 弹窗失败不影响面板 */
            }
          }
          writeNotified(seen)
        }, [snapshot, notifyOn])

        const urgent = snapshot.counts.urgent || 0
        const live = snapshot.counts.live || 0
        const hint = t('entry.label') + (urgent > 0 ? ' · ' + t('strip.urgent') + ' ' + urgent : ' · ' + live)
        return h(
          React.Fragment,
          null,
          h('style', null, CSS),
          h(
            'button',
            {
              type: 'button',
              className: 'twr-entry',
              'data-urgent': urgent > 0 ? '1' : '0',
              title: hint,
              'aria-label': hint,
              onClick: openPanel,
            },
            h(Glyph, { size: 13 }),
            urgent > 0 ? h('span', { className: 'twr-entry__badge' }, String(urgent)) : null,
          ),
        )
      }
    }

    /** 按会话 id 打开会话：已核实形态是裸字符串（见 dsh-better-sidebar 调用点）。 */
    function openSessionById(ctx, sessionId) {
      const uiWorkspace = getService(ctx, 'uiWorkspace')
      if (typeof uiWorkspace?.openSession !== 'function') return
      try {
        uiWorkspace.openSession(sessionId)
        return
      } catch {
        /* 兼容按对象寻址的形态 */
      }
      try {
        uiWorkspace.openSession({ kind: 'id', id: sessionId })
      } catch {
        /* 打不开会话不影响面板 */
      }
    }

    /** 打开右侧栏并选中本 tab：先登记类型，再按地址选 tab，两步都容错。 */
    function makeOpener(ctx) {
      return function openPanel() {
        const layout = getService(ctx, 'layout')
        const right = getService(ctx, 'sidebarRight')
        try {
          if (typeof layout?.openRightbar === 'function') layout.openRightbar(true, false)
        } catch {
          /* 右栏已开或宿主拒绝：继续尝试选 tab */
        }
        const opened = () => {
          try {
            const tabs = right?.openTabs?.getSnapshot?.()
            if (!Array.isArray(tabs)) return false
            return tabs.some((row) => row && row.kind === KIND)
          } catch {
            return false
          }
        }
        try {
          if (typeof right?.openTab === 'function') right.openTab(KIND)
        } catch {
          /* 下面还有带 params 的兼容形态 */
        }
        if (!opened()) {
          try {
            if (typeof right?.openTab === 'function') right.openTab(KIND, { params: {} })
          } catch {
            /* 宿主没有右栏：入口点击静默失败，面板不会出现 */
          }
        }
      }
    }

    async function apply(ctx) {
      const tabs = ctx.sidebarRightTabs
      if (!tabs || typeof tabs.register !== 'function') return

      const t = makeT(detectLocale(ctx))
      const store = createStore()
      const openPanel = makeOpener(ctx)

      const definition = {
        id: ID,
        kind: KIND,
        title: () => t('title'),
        priority: 'extension',
        // 面板关掉就卸载：轮询随订阅自然停止，不留后台定时器
        keepMounted: false,
        guide: [
          {
            id: 'tower.open',
            order: 30,
            title: () => t('title'),
            description: () => t('guide.desc'),
          },
        ],
      }

      let disposeTab = null
      try {
        disposeTab = tabs.register(definition)
      } catch (error) {
        console.warn('[tower] 右栏 tab 登记失败，面板不出现（宿主其它功能不受影响）:', error)
        return
      }

      const slots = getService(ctx, 'slots')
      let disposeBody = null
      let disposeTitle = null
      let disposeEntry = null
      if (typeof slots?.inject === 'function' && typeof slots.register === 'function') {
        try {
          disposeBody = slots.inject('sidebar.right.pane.tab', () =>
            slots.register({ name: 'sidebar.right.pane.tab', key: ID }, makePanel(ctx, t, store)),
          )
          disposeTitle = slots.inject('sidebar.right.pane.tab.title', () =>
            slots.register({ name: 'sidebar.right.pane.tab.title', key: ID }, makeTitle(t, store)),
          )
        } catch (error) {
          console.warn('[tower] 面板正文挂载失败（只剩 tab 标题）:', error)
        }
        try {
          disposeEntry = slots.inject('conversation.input.right', () =>
            slots.register(
              { name: 'conversation.input.right', id: 'dsh-tower-entry', order: 40 },
              makeEntry(t, store, openPanel, ctx),
            ),
          )
        } catch (error) {
          console.warn('[tower] 输入框入口挂载失败（仍可从右栏 tab 打开）:', error)
        }
      }

      const cleanup = () => {
        for (const dispose of [disposeEntry, disposeTitle, disposeBody, disposeTab]) {
          try {
            dispose?.()
          } catch {
            /* 卸载阶段的异常不冒泡 */
          }
        }
      }
      if (typeof ctx.effect === 'function') ctx.effect(() => cleanup)
      else ctx.on('dispose', cleanup)
    }

    return {
      inject: ['sidebarRightTabs'],
      apply,
      // 仅供离线测试使用：不参与宿主装配。
      __test: { makePanel, makeTitle, makeEntry, makeT, createStore, notificationCandidates, pruneSeen, groupFlights, renderReportMarkdown, attentionKeyOf, filterAttention, groupAttention, pruneIgnored, audibleAttention, readOnboard, writeOnboard, MUTE_MS },
    }
  },
})
