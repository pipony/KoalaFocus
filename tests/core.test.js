const core = require('./extract');
let passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ok ' + name); }
  catch (e) { failed++; console.error('  FAIL ' + name + '\n    ' + e.message); }
}
function eq(actual, expected, msg) {
  const ja = JSON.stringify(actual), je = JSON.stringify(expected);
  if (ja !== je) throw new Error((msg || '') + ' want=' + je + ' got=' + ja);
}

// ---- helpers ----
function mkState(opts) { const s = core.defaultState(0); return Object.assign(s, opts); }
function mkTask(zone, text, extra) {
  return Object.assign({ id: core.genId(1), text: text, zone: zone, labels: [], subtasks: [],
    focusMs: 0, focusMsToday: 0, minLine: null, minLineMet: false, rolledOver: false,
    createdAt: 1, completedAt: null }, extra || {});
}
function by(st, txt) { return st.tasks.find(t => t.text === txt); }

t('todayStr 本地时区 YYYY-MM-DD', () => {
  eq(core.todayStr(new Date(2026, 7, 26, 23, 59)), '2026-08-26');
  eq(core.todayStr(new Date(2026, 0, 2, 0, 0)), '2026-01-02');
});
t('formatDuration 不足1小时省略小时段', () => {
  eq(core.formatDuration(0), '0min');
  eq(core.formatDuration(23 * 60000), '23min');
});
t('formatDuration 超一小时 Xh YYmin', () => {
  eq(core.formatDuration(83 * 60000), '1h 23min');
  eq(core.formatDuration(3600000), '1h 0min');
});
t('computeProgress 完成占比', () => {
  eq(core.computeProgress([{zone:'done'},{zone:'inbox'},{zone:'done'},{zone:'doing'}]), {done:2,total:4,pct:50});
});
t('computeProgress 空列表', () => {
  eq(core.computeProgress([]), {done:0,total:0,pct:0});
});
t('defaultState 含8个预设标签与默认参数', () => {
  const s = core.defaultState(0);
  eq(s.settings.labels.length, 8);
  eq(s.settings.labels[0], {name:'AI处理', color:'#7C5CFF'});
  eq(s.settings.maxDoing, 2);
  eq(s.settings.focusRemindMin, 45);
  eq(s.settings.restMin, 5);
  eq(s.tasks, []); eq(s.history, []); eq(s.focusSession, null);
});
t('genId 格式且不重复', () => {
  const a = core.genId(1000), b = core.genId(1000);
  if (!/^t_\d+_\d+$/.test(a)) throw new Error('bad id format: ' + a);
  if (a === b) throw new Error('ids not unique');
});

// ---- Task 2: rollover ----
t('同日不触发', () => {
  const s = mkState({ lastActiveDate: '2026-08-26' });
  const r = core.rollover(s, new Date(2026, 7, 26, 10, 0));
  eq(r.changed, false);
});
t('昨日done归档、未完成滚入inbox并清理当日字段', () => {
  const s = mkState({ lastActiveDate: '2026-08-25', todayFocusMs: 60000, tasks: [
    mkTask('done', 'A', { completedAt: 5 }),
    mkTask('inbox', 'B', { minLine: { type: 'focus', minutes: 30 }, focusMsToday: 120000 }),
    mkTask('doing', 'C', { focusMs: 300000 })
  ]});
  const r = core.rollover(s, new Date(2026, 7, 26, 9, 0));
  eq(r.changed, true);
  eq(r.state.history.length, 1);
  eq(r.state.history[0].date, '2026-08-25');
  eq(r.state.history[0].focusMs, 60000);
  eq(r.state.history[0].tasks.map(x => x.text), ['A']);
  eq(r.state.tasks.map(x => x.text).sort(), ['B', 'C']);
  eq(r.state.tasks.every(x => x.zone === 'inbox' && x.rolledOver === true), true);
  eq(by(r.state, 'B').minLine, null);
  eq(by(r.state, 'B').focusMsToday, 0);
  eq(by(r.state, 'C').focusMs, 300000);
  eq(r.state.todayFocusMs, 0);
  eq(r.state.lastActiveDate, '2026-08-26');
});
t('每日固定事项注入且按文本去重', () => {
  const s = mkState({ lastActiveDate: '2026-08-25', tasks: [mkTask('inbox', '日报')],
    settings: Object.assign(core.defaultState(0).settings, { dailyFixed: [
      { text: '日报', labels: ['无脑'], subtasks: [] },
      { text: '晨间回顾', labels: ['深度'], subtasks: [{ text: '过一遍昨日遗留', done: false }] }
    ]}) });
  const r = core.rollover(s, new Date(2026, 7, 26, 9, 0));
  eq(r.state.tasks.filter(x => x.text === '日报').length, 1);   // 已存在不重复注入
  const fx = by(r.state, '晨间回顾');
  eq(fx.zone, 'inbox'); eq(fx.labels, ['深度']);
  eq(fx.subtasks.length, 1);
  eq(fx.subtasks[0].text, '过一遍昨日遗留');
  eq(fx.subtasks[0].done, false);
});
t('rollover：固定事项注入的子任务带唯一 id（勾选/📌/✕ 依赖 data-sid 定位）', () => {
  const s = mkState({ lastActiveDate: '2026-08-25',
    settings: Object.assign(core.defaultState(0).settings, { dailyFixed: [
      { text: '晨间回顾', labels: [], subtasks: [{ text: 'a', done: false }, { text: 'b', done: false }] }] }) });
  const r = core.rollover(s, new Date(2026, 7, 26, 9, 0));
  const subs = by(r.state, '晨间回顾').subtasks;
  eq(subs.map(x => x.text), ['a', 'b']);
  eq(subs.every(x => typeof x.id === 'string' && /^t_\d+_\d+$/.test(x.id)), true);
  eq(subs[0].id === subs[1].id, false);   // 同批注入也互不重复
  eq(subs.every(x => x.done === false && x.doneAt == null), true);
});
t('聚焦会话跨天：已聚焦时长入昨日归档、会话延续到今天', () => {
  const task = mkTask('doing', 'A');
  const startAt = new Date(2026, 7, 25, 23, 0).getTime();
  const now = new Date(2026, 7, 26, 9, 0);
  const s = mkState({ lastActiveDate: '2026-08-25', todayFocusMs: 600000,
    tasks: [task], focusSession: { taskId: task.id, startAt: startAt } });
  const r = core.rollover(s, now);
  eq(r.state.history[0].focusMs, 600000 + 10 * 3600000);        // 10h 会话时长计入昨日
  eq(r.state.focusSession.taskId, task.id);
  eq(r.state.focusSession.startAt, now.getTime());               // 会话起点重置为现在
  eq(r.state.todayFocusMs, 0);
});
t('多天空缺一次性合并，只为最后活跃日建条目、中间空日不建', () => {
  const s = mkState({ lastActiveDate: '2026-08-20', tasks: [mkTask('done', 'A', { completedAt: 5 }), mkTask('inbox', 'B')] });
  const r = core.rollover(s, new Date(2026, 7, 26, 9, 0));
  eq(r.state.history.length, 1);              // 只有 8-20 一条，8-21..8-25 不生成
  eq(r.state.history[0].date, '2026-08-20');
  eq(r.state.history[0].tasks.map(x => x.text), ['A']);
  eq(by(r.state, 'B').zone, 'inbox');
});
t('昨日无完成且无聚焦不生成空历史条目', () => {
  const s = mkState({ lastActiveDate: '2026-08-25', tasks: [mkTask('inbox', 'B')] });
  const r = core.rollover(s, new Date(2026, 7, 26, 9, 0));
  eq(r.state.history.length, 0);
});

// ---- Task 3: 复制格式与批量解析 ----
t('格式化：完成态前缀/标签#/缩进子任务', () => {
  const tasks = [
    mkTask('inbox', 'MySQL 压测', { labels: ['脚本', '时效'], subtasks: [
      { id: 's1', text: '建表造数', done: false }, { id: 's2', text: '跑压测', done: true }] })
  ];
  eq(core.formatTasksAsText(tasks),
    '[ ] MySQL 压测  #脚本 #时效\n    [ ] 建表造数\n    [x] 跑压测');
});
t('格式化：完成事项为 [x]', () => {
  eq(core.formatTasksAsText([mkTask('done', 'A', { labels: ['沟通'] })]), '[x] A  #沟通');
});
t('解析：普通多行每行一事', () => {
  eq(core.parseBulkText('任务A\n任务B'), [
    { text: '任务A', labels: [], subtasks: [], done: false },
    { text: '任务B', labels: [], subtasks: [], done: false }]);
});
t('解析：剥离 - [ ] / [x] 前缀，[x] 视为完成', () => {
  const r = core.parseBulkText('- [ ] 任务A\n- [x] 任务B');
  eq(r[0], { text: '任务A', labels: [], subtasks: [], done: false });
  eq(r[1].done, true);
});
t('解析：复制格式完整恢复（round-trip）', () => {
  const text = '[ ] MySQL 压测  #脚本 #时效\n    [ ] 建表造数\n    [x] 跑压测\n[x] 回复 XXX  #沟通';
  const r = core.parseBulkText(text);
  eq(r[0], { text: 'MySQL 压测', labels: ['脚本', '时效'],
    subtasks: [{ text: '建表造数', done: false }, { text: '跑压测', done: true }], done: false });
  eq(r[1], { text: '回复 XXX', labels: ['沟通'], subtasks: [], done: true });
});
t('解析：空行跳过；无前置任务的缩进行按独立事项', () => {
  const r = core.parseBulkText('\n  孤行\n');
  eq(r.length, 1); eq(r[0].text, '孤行');
});
t('解析：重复标签去重', () => {
  const r = core.parseBulkText('A #脚本 #脚本');
  eq(r[0].labels, ['脚本']);
});

// ---- 今日收尾（结构化条目 + 选择复制） ----
t('收尾条目：今天完成的任务及其今天完成的子任务；昨天完成的不计；done/time 字段', () => {
  const T = new Date(2026, 7, 26, 10, 0).getTime();
  const Y = new Date(2026, 7, 25, 10, 0).getTime();
  const tasks = [
    mkTask('done', 'MySQL 压测', { completedAt: T, timeBlocks: [14, 9], focusMsToday: 83 * 60000, subtasks: [   // 时间块乱序→排序；聚焦时长并列
      { id: '1', text: '建表造数', done: true, doneAt: T },
      { id: '2', text: '旧子项', done: true, doneAt: Y }] }),   // 昨天勾选的子任务不计
    mkTask('done', '监控脚本', { completedAt: T }),
    mkTask('done', '昨天完成的', { completedAt: Y }),   // 昨天完成的任务整个不计
    mkTask('inbox', '整理监控结论', { focusMsToday: 20 * 60000, subtasks: [{ id: '3', text: '汇总数据', done: true, doneAt: T }] })
  ];
  eq(core.buildWrapupItems(tasks, '2026-08-26'), [
    { taskId: tasks[0].id, text: 'MySQL 压测', subs: [{ subId: '1', text: '建表造数' }], done: true, time: '9、14点 · 1h 23min' },
    { taskId: tasks[1].id, text: '监控脚本', subs: [], done: true, time: '' },
    { taskId: tasks[3].id, text: '整理监控结论', subs: [{ subId: '3', text: '汇总数据' }], done: false, time: '20min' }
  ]);
});
t('收尾条目：未完成任务只看今天完成的子任务；无时间块仅显聚焦时长', () => {
  const T = new Date(2026, 7, 26, 10, 0).getTime();
  const Y = new Date(2026, 7, 25, 10, 0).getTime();
  const tasks = [
    mkTask('doing', '排查', { timeBlocks: [15], subtasks: [
      { id: '1', text: '昨天下项', done: true, doneAt: Y },   // 不计
      { id: '2', text: '今天下项', done: true, doneAt: T }] }),
    mkTask('inbox', '空任务')
  ];
  const items = core.buildWrapupItems(tasks, '2026-08-26');
  eq(items.length, 1);
  eq(items[0].subs, [{ subId: '2', text: '今天下项' }]);
  eq(items[0].done, false);
  eq(items[0].time, '15点');
  eq(core.buildWrapupItems([], '2026-08-26'), []);
});
t('收尾复制：任务 ：子1；子2；临时改名生效；无选中子任务只出任务名；done/time 不进复制', () => {
  const items = [
    { taskId: 'a', text: '任务1', done: true, time: '9点', subs: [{ subId: 's1', text: '子1' }, { subId: 's2', text: '子2' }] },
    { taskId: 'b', text: '任务3', done: true, time: '', subs: [] },
    { taskId: 'c', text: '任务2', done: false, time: '10、14点', subs: [{ subId: 's3', text: '子3' }] }
  ];
  const sel = new Set(['a', 'a/s1', 'a/s2', 'b']);
  eq(core.formatWrapupText(items, { 'a/s2': '子任务2改' }, sel),
    '任务1 ：子1；子任务2改\n任务3');
});
t('收尾复制：任务未选但有选中子任务 → 任务名 ：选中项；全不选为空串', () => {
  const items = [{ taskId: 'c', text: '任务2', subs: [{ subId: 's3', text: '子3' }, { subId: 's4', text: '子4' }] }];
  eq(core.formatWrapupText(items, {}, new Set(['c/s4'])), '任务2 ：子4');
  eq(core.formatWrapupText(items, {}, new Set()), '');
});
t('checkMinLine：focus 型按当日聚焦达成', () => {
  eq(core.checkMinLine(mkTask('doing', 'A', { minLine: { type: 'focus', minutes: 30 }, focusMsToday: 1800000 })).minLineMet, true);
  eq(core.checkMinLine(mkTask('doing', 'A', { minLine: { type: 'focus', minutes: 30 }, focusMsToday: 1799999 })).minLineMet, false);
});
t('checkMinLine：subtask 型按已勾选总数达成', () => {
  const t1 = mkTask('doing', 'A', { minLine: { type: 'subtask', count: 1 },
    subtasks: [{ id: '1', text: 'x', done: true }, { id: '2', text: 'y', done: false }] });
  eq(core.checkMinLine(t1).minLineMet, true);
});
t('checkMinLine：已绿不再计算、未设置返回原对象语义', () => {
  const t1 = mkTask('doing', 'A', { minLine: { type: 'focus', minutes: 30 }, minLineMet: true, focusMsToday: 0 });
  eq(core.checkMinLine(t1).minLineMet, true);
  eq(core.checkMinLine(mkTask('inbox', 'B')).minLineMet, false);
});
t('settleFocusSession：累计到事项与今日总量并触发min-line', () => {
  const task = mkTask('doing', 'A', { minLine: { type: 'focus', minutes: 30 } });
  const s = mkState({ tasks: [task], todayFocusMs: 60000, focusSession: { taskId: task.id, startAt: 1000000 } });
  const r = core.settleFocusSession(s, 1000000 + 1800000);   // 会话30min
  eq(r.state.focusSession, null);
  eq(r.state.tasks[0].focusMs, 1800000);
  eq(r.state.tasks[0].focusMsToday, 1800000);
  eq(r.state.todayFocusMs, 1860000);
  eq(r.state.tasks[0].minLineMet, true);
  eq(r.needRest, false);   // 30 < 45
});
t('settleFocusSession：达到提醒阈值', () => {
  const task = mkTask('doing', 'A');
  const s = mkState({ tasks: [task], focusSession: { taskId: task.id, startAt: 0 } });
  const r = core.settleFocusSession(s, 46 * 60000);
  eq(r.needRest, true); eq(r.sessionMs, 46 * 60000);
});
t('settleFocusSession：无会话/事项已删仍安全', () => {
  const s0 = mkState({});
  eq(core.settleFocusSession(s0, 100).state.todayFocusMs, 0);
  const s1 = mkState({ todayFocusMs: 0, focusSession: { taskId: 'ghost', startAt: 0 } });
  const r1 = core.settleFocusSession(s1, 60000);
  eq(r1.state.todayFocusMs, 60000); eq(r1.state.tasks, []);
});

// ---- 批次2：标签优先级 / 提醒字段 ----
t('labelPriorityOf：无标签为0', () => {
  eq(core.labelPriorityOf(mkTask('inbox', 'A'), [{name:'脚本',color:'#000'}]), 0);
});
t('labelPriorityOf：多标签取最优先（最大值）', () => {
  const labels = [{name:'脚本',color:'#000',priority:2},{name:'无脑',color:'#000',priority:-1},{name:'时效',color:'#000'}];
  eq(core.labelPriorityOf(mkTask('inbox','A',{labels:['无脑']}), labels), -1);
  eq(core.labelPriorityOf(mkTask('inbox','A',{labels:['脚本','无脑']}), labels), 2);
});
t('labelPriorityOf：标签缺 priority 字段按0', () => {
  eq(core.labelPriorityOf(mkTask('inbox','A',{labels:['时效']}), [{name:'时效',color:'#000'}]), 0);
});
t('rollover：提醒字段跨天清空', () => {
  const s = mkState({ lastActiveDate: '2026-08-25',
    tasks: [mkTask('inbox','B',{remindAt: 12345, reminded: true})] });
  const r = core.rollover(s, new Date(2026, 7, 26, 9, 0));
  eq(by(r.state, 'B').remindAt, null);
  eq(by(r.state, 'B').reminded, false);
});

// ---- 批次4：focusLog / 时间轴 ----
t('settleFocusSession：追加今日聚焦区间到 focusLog（带 taskId）', () => {
  const task = mkTask('doing', 'A');
  const s = mkState({ tasks: [task], focusSession: { taskId: task.id, startAt: 1000000 }, focusLog: [{start: 5, end: 600000}] });
  const r = core.settleFocusSession(s, 1000000 + 120000);
  eq(r.state.focusLog, [{start:5,end:600000},{start:1000000,end:1120000,taskId:task.id}]);   // 批次20：新段带归属；旧段缺 taskId 原样保留
});
t('rollover：focusLog 跨天清空', () => {
  const s = mkState({ lastActiveDate: '2026-08-25', focusLog: [{start:1,end:2}], tasks: [mkTask('inbox','B')] });
  const r = core.rollover(s, new Date(2026, 7, 26, 9, 0));
  eq(r.state.focusLog, []);
});
t('layoutTimeline：区间映射、边界钳制与丢弃零宽', () => {
  const base = new Date(2026, 7, 26, 0, 0, 0).getTime();
  const r1 = core.layoutTimeline([{start: base + 10*3600000, end: base + 11*3600000, taskId: 't1'}], base, 9, 22);
  eq(r1.length, 1);
  if (Math.abs(r1[0].leftPct - 100/13) > 0.01) throw new Error('left wrong: ' + r1[0].leftPct);
  if (Math.abs(r1[0].widthPct - 100/13) > 0.01) throw new Error('width wrong: ' + r1[0].widthPct);
  eq(r1[0].seg, {start: base + 10*3600000, end: base + 11*3600000, taskId: 't1'});   // 批次24：块携带原区间（渲染任务名用）
  const r2 = core.layoutTimeline([{start: base + 8*3600000, end: base + 9.5*3600000}], base, 9, 22);
  eq(r2.length, 1);
  if (Math.abs(r2[0].leftPct) > 0.01) throw new Error('clamp-left wrong');
  if (Math.abs(r2[0].widthPct - 50/13) > 0.01) throw new Error('clamp-width wrong');
  eq(core.layoutTimeline([{start: base + 23*3600000, end: base + 23.5*3600000}], base, 9, 22), []);   // 完全在 22 点后丢弃
});

// ---- 今日收尾：选择联动 ----
t('收尾选择：点任务=全选、再点全取消；任一子任务选中任务即勾上', () => {
  const items = [{ taskId: 'a', text: 'A', subs: [{ subId: 's1', text: '1' }, { subId: 's2', text: '2' }] }];
  let sel = core.toggleWrapupKey(items, new Set(), 'a');
  eq([...sel].sort(), ['a', 'a/s1', 'a/s2']);
  sel = core.toggleWrapupKey(items, sel, 'a');
  eq([...sel], []);
  sel = core.toggleWrapupKey(items, sel, 'a/s1');
  eq([...sel].sort(), ['a', 'a/s1']);   // 新语义：一个子任务选中→任务即勾上
  sel = core.toggleWrapupKey(items, sel, 'a/s2');
  eq([...sel].sort(), ['a', 'a/s1', 'a/s2']);
});
t('收尾选择：取消子任务后仍有其他选中则任务保持；最后一个取消才去掉任务勾', () => {
  const items = [{ taskId: 'a', text: 'A', subs: [{ subId: 's1', text: '1' }, { subId: 's2', text: '2' }] }];
  let sel = new Set(['a', 'a/s1', 'a/s2']);
  sel = core.toggleWrapupKey(items, sel, 'a/s1');
  eq([...sel].sort(), ['a', 'a/s2']);   // s2 仍选→任务保持勾选
  sel = core.toggleWrapupKey(items, sel, 'a/s2');
  eq([...sel], []);   // 子任务全取消→任务勾选去掉
});

// ---- 批次12：休息提醒轮次累计 ----
t('settleFocusSession：轮次累计跨会话触发休息阈值', () => {
  const a = mkTask('doing', 'A');
  const s1 = mkState({ tasks: [a], focusSession: { taskId: a.id, startAt: 0 } });
  const r1 = core.settleFocusSession(s1, 20 * 60000);   // 第一段 20min
  eq(r1.needRest, false);
  eq(r1.state.cycleFocusMs, 20 * 60000);
  const b = mkTask('doing', 'B');
  const s2 = mkState({ tasks: [b], cycleFocusMs: 20 * 60000, focusSession: { taskId: b.id, startAt: 0 } });
  const r2 = core.settleFocusSession(s2, 26 * 60000);   // 第二段 26min，累计 46 ≥ 45
  eq(r2.needRest, true);
  eq(r2.state.cycleFocusMs, 46 * 60000);
});
t('rollover：cycleFocusMs 跨天清零（新一天新轮次）', () => {
  const s = mkState({ lastActiveDate: '2026-08-25', cycleFocusMs: 12345, tasks: [mkTask('inbox', 'B')] });
  const r = core.rollover(s, new Date(2026, 7, 26, 9, 0));
  eq(r.state.cycleFocusMs, 0);
});

// ---- 批次13：统计 ----
t('rollover：focusLog 归档进对应历史日', () => {
  const s = mkState({ lastActiveDate: '2026-08-25', focusLog: [{start: 1, end: 2}],
    tasks: [mkTask('done', 'A', { completedAt: 5 })] });
  const r = core.rollover(s, new Date(2026, 7, 26, 9, 0));
  eq(r.state.history[0].focusLog, [{start: 1, end: 2}]);
  eq(r.state.focusLog, []);
});
t('buildStatsDays：历史合并、今天注入、空档补零、范围外排除', () => {
  const s = mkState({ history: [{ date: '2026-08-24', focusMs: 600000, tasks: [mkTask('done', 'X')], focusLog: [{start: 1, end: 2}] }],
    tasks: [mkTask('doing', 'T')], todayFocusMs: 300000, focusLog: [{start: 3, end: 4}] });
  const days = core.buildStatsDays(s, '2026-08-24', '2026-08-26', '2026-08-26');
  eq(days.length, 3);
  eq(days[0], { date: '2026-08-24', focusMs: 600000, tasks: s.history[0].tasks, focusLog: [{start:1,end:2}], isToday: false });
  eq(days[1], { date: '2026-08-25', focusMs: 0, tasks: [], focusLog: [], isToday: false });   // 空档补零
  eq(days[2].isToday, true);
  eq(days[2].focusMs, 300000);
  eq(days[2].tasks, s.tasks);
  eq(days[2].focusLog, [{start: 3, end: 4}]);
});
t('labelFocusTotals：多标签均摊、无标签桶、按时长降序', () => {
  const labels = [{name:'脚本',color:'#000'},{name:'无脑',color:'#111'}];
  const days = [{ date: '2026-08-26', focusMs: 0, isToday: true, focusLog: [], tasks: [
    mkTask('done', 'A', { labels: ['脚本', '无脑'], focusMsToday: 60000 }),   // 各 30000
    mkTask('done', 'B', { focusMsToday: 20000 }),                             // 无标签 20000
    mkTask('done', 'C', { labels: ['脚本'], focusMs: 999999, focusMsToday: 0 })   // 批次14：仅累计值不算当日
  ]}];
  eq(core.labelFocusTotals(days, labels), [
    { name: '脚本', color: '#000', ms: 30000 },
    { name: '无脑', color: '#111', ms: 30000 },
    { name: '无标签', color: '#94A3B8', ms: 20000 }
  ]);
});

// ---- 批次20：编辑/删除今日聚焦段 ----
function mkFocusState(extra) {   // 一个已落库的 60min 聚焦段（10:00–11:00），任务与各计数器同步
  const task = mkTask('doing', 'A', { focusMs: 3600000, focusMsToday: 3600000 });
  return Object.assign(mkState({
    tasks: [task], todayFocusMs: 3600000, cycleFocusMs: 1800000,
    focusLog: [{ start: 1000000, end: 1000000 + 3600000, taskId: task.id }]
  }), extra || {});
}
t('editTodayFocusSegment：缩短区间同步各计数器与 focusLog', () => {
  const s = mkFocusState();
  const r = core.editTodayFocusSegment(s, 0, 1000000, 1000000 + 25 * 60000);   // 60min → 25min
  eq(r.ok, true);
  eq(r.state.tasks[0].focusMs, 25 * 60000);
  eq(r.state.tasks[0].focusMsToday, 25 * 60000);
  eq(r.state.todayFocusMs, 25 * 60000);
  eq(r.state.cycleFocusMs, 0);   // 30min - 35min 钳制为 0
  eq(r.state.focusLog, [{ start: 1000000, end: 1000000 + 25 * 60000, taskId: s.tasks[0].id }]);
});
t('editTodayFocusSegment：删除段全额扣减并移除区间', () => {
  const s = mkFocusState();
  const r = core.editTodayFocusSegment(s, 0, null, null);
  eq(r.ok, true);
  eq(r.state.tasks[0].focusMs, 0);
  eq(r.state.tasks[0].focusMsToday, 0);
  eq(r.state.todayFocusMs, 0);
  eq(r.state.cycleFocusMs, 0);   // 30min - 60min 钳制为 0
  eq(r.state.focusLog, []);
});
t('editTodayFocusSegment：非法区间/越界下标拒绝且不动状态', () => {
  const s = mkFocusState();
  eq(core.editTodayFocusSegment(s, 0, 1000000 + 50 * 60000, 1000000 + 10 * 60000).ok, false);   // end <= start
  eq(core.editTodayFocusSegment(s, 5, 1000000, 1000000 + 60000).ok, false);                     // 下标越界
  const r = core.editTodayFocusSegment(s, 0, 1000000 + 50 * 60000, 1000000 + 10 * 60000);
  eq(JSON.stringify(r.state), JSON.stringify(s));   // 拒绝时返回原状态
});
t('editTodayFocusSegment：最低完成线重评估（虚增撑绿可退回）', () => {
  const task = mkTask('doing', 'A', { focusMs: 3600000, focusMsToday: 3600000,
    minLine: { type: 'focus', minutes: 30 }, minLineMet: true });
  const s = mkState({ tasks: [task], todayFocusMs: 3600000, cycleFocusMs: 0,
    focusLog: [{ start: 1000000, end: 1000000 + 3600000, taskId: task.id }] });
  const r = core.editTodayFocusSegment(s, 0, 1000000, 1000000 + 20 * 60000);   // 60→20min，低于 30min 完成线
  eq(r.state.tasks[0].minLineMet, false);
  eq(core.editTodayFocusSegment(s, 0, 1000000, 1000000 + 35 * 60000).state.tasks[0].minLineMet, true);   // 仍达标保持绿
});
t('editTodayFocusSegment：段无归属（旧数据）只调今日总量不动任务', () => {
  const task = mkTask('doing', 'A', { focusMs: 3600000, focusMsToday: 3600000 });
  const s = mkState({ tasks: [task], todayFocusMs: 3600000,
    focusLog: [{ start: 1000000, end: 1000000 + 3600000 }] });   // 无 taskId
  const r = core.editTodayFocusSegment(s, 0, null, null);
  eq(r.ok, true);
  eq(r.state.todayFocusMs, 0);
  eq(r.state.tasks[0].focusMs, 3600000);   // 任务计数不动（归属未知，不可乱扣）
  eq(r.state.focusLog, []);
});

// ---- 批次21：已完成子任务折叠 ----
t('visibleSubs 展开时返回全部且保持原顺序', () => {
  const subs = [{ id: 'a', text: 'A', done: true }, { id: 'b', text: 'B', done: false },
                { id: 'c', text: 'C', done: true }];
  const r = core.visibleSubs(subs, false);
  eq(r.rows.map(s => s.id), ['a', 'b', 'c']);   // 交错顺序不重排
  eq(r.doneCount, 2);
});
t('visibleSubs 折叠时只留未完成，已完成计数正确', () => {
  const subs = [{ id: 'a', text: 'A', done: true }, { id: 'b', text: 'B', done: false },
                { id: 'c', text: 'C', done: true }];
  const r = core.visibleSubs(subs, true);
  eq(r.rows.map(s => s.id), ['b']);
  eq(r.doneCount, 2);
});
t('visibleSubs 全部完成且折叠 → 行空、计数=全部', () => {
  const subs = [{ id: 'a', text: 'A', done: true }, { id: 'c', text: 'C', done: true }];
  const r = core.visibleSubs(subs, true);
  eq(r.rows, []);
  eq(r.doneCount, 2);
});
t('visibleSubs 无已完成时折叠与展开等价', () => {
  const subs = [{ id: 'b', text: 'B', done: false }];
  eq(core.visibleSubs(subs, true).rows.length, 1);
  eq(core.visibleSubs(subs, true).doneCount, 0);
});
t('visibleSubs 子任务缺失（null/undefined）容错', () => {
  eq(core.visibleSubs(undefined, true), { rows: [], doneCount: 0 });
  eq(core.visibleSubs(null, false), { rows: [], doneCount: 0 });
});

// ---- 批次22：存在天数 / 距上次操作天数 ----
t('dayGap 本地日历日差：同日=0、跨午夜=1、多日累计', () => {
  eq(core.dayGap(new Date(2026, 8, 11, 23, 59).getTime(), new Date(2026, 8, 11, 0, 1).getTime()), 0);   // 同一天（时刻乱序无妨）
  eq(core.dayGap(new Date(2026, 8, 11, 23, 59).getTime(), new Date(2026, 8, 12, 0, 1).getTime()), 1);   // 跨午夜
  eq(core.dayGap(new Date(2026, 8, 9).getTime(), new Date(2026, 8, 12).getTime()), 3);
  eq(core.dayGap(new Date(2026, 7, 31).getTime(), new Date(2026, 8, 1).getTime()), 1);                  // 跨月
});
t('taskAgeDays 未完成按今天算，当天创建=0', () => {
  const now = new Date(2026, 8, 12, 10, 0).getTime();
  eq(core.taskAgeDays(mkTask('inbox', 'A', { createdAt: now }), now), 0);
  eq(core.taskAgeDays(mkTask('inbox', 'A', { createdAt: new Date(2026, 8, 9, 8, 0).getTime() }), now), 3);
});
t('taskAgeDays 已完成定格在完成日，不再随今天增长', () => {
  const now = new Date(2026, 8, 12, 10, 0).getTime();
  const t = mkTask('done', 'A', { createdAt: new Date(2026, 8, 2).getTime(), completedAt: new Date(2026, 8, 7).getTime() });
  eq(core.taskAgeDays(t, now), 5);   // 完成那天是第5天，今天已第10天但不更新
});
t('taskStaleDays 按上次操作算（工作日差，跳过周末），今天操作过=0', () => {
  const now = new Date(2026, 8, 12, 10, 0).getTime();   // 周六
  eq(core.taskStaleDays(mkTask('inbox', 'A', { createdAt: 1, lastOpAt: now }), now), 0);
  eq(core.taskStaleDays(mkTask('inbox', 'A', { createdAt: 1, lastOpAt: new Date(2026, 8, 9, 20, 0).getTime() }), now), 2);   // 周三→周六：周四、周五（周六不计）
});
t('taskStaleDays 无记录回退创建时间；未来时刻钳为0', () => {
  const now = new Date(2026, 8, 12, 10, 0).getTime();   // 周六
  eq(core.taskStaleDays(mkTask('inbox', 'A', { createdAt: new Date(2026, 8, 10).getTime() }), now), 1);   // 周四→周六：只过周五
  eq(core.taskStaleDays(mkTask('inbox', 'A', { createdAt: 1, lastOpAt: now + 60000 }), now), 0);
});

// ---- 批次24/25：时间块规划（跨天清空） / 复合标签（ANY 分组） / 热力图色阶 / 工作日差 ----
t('rollover：timeBlocks 跨天清空（时间块仅当天生效），归档任务原样保留', () => {
  const s = mkState({ lastActiveDate: '2026-08-25', tasks: [
    mkTask('inbox', 'B', { timeBlocks: [14, 16] }),
    mkTask('done', 'A', { completedAt: 5, timeBlocks: [9] })
  ]});
  const r = core.rollover(s, new Date(2026, 8, 26, 9, 0));
  eq(by(r.state, 'B').timeBlocks, []);
  eq(r.state.history[0].tasks.find(x => x.text === 'A').timeBlocks, [9]);   // 归档只读，字段不动
});
t('defaultState 含 compositeLabels 默认空数组', () => {
  eq(core.defaultState(0).settings.compositeLabels, []);
});
t('defaultState 含 blockLabel 默认「阻塞等待」', () => {
  eq(core.defaultState(0).settings.blockLabel, '阻塞等待');
});
t('expandFilterGroups：复合标签成一组（组内任一命中），普通标签单成一组', () => {
  const cs = [{ name: '杂', color: '#000', members: ['无脑', '3分钟'] }];
  eq(core.expandFilterGroups(['杂'], cs), [['3分钟', '无脑']]);
  eq(core.expandFilterGroups(['杂', '深度'], cs), [['3分钟', '无脑'], ['深度']]);   // 组间 AND、组内 ANY
  eq(core.expandFilterGroups(['深度'], cs), [['深度']]);
});
t('expandFilterGroups：复合与普通混选各自成组、未知名字原样、无复合配置安全', () => {
  const cs = [{ name: '杂', color: '#000', members: ['无脑', '3分钟'] }];
  eq(core.expandFilterGroups(['杂', '无脑'], cs), [['3分钟', '无脑'], ['无脑']]);
  eq(core.expandFilterGroups(['幽灵'], cs), [['幽灵']]);   // 复合已删/未知 → 原样（匹配不到即无结果）
  eq(core.expandFilterGroups(['深度'], null), [['深度']]);
  eq(core.expandFilterGroups([], cs), []);
});
t('heatLevel：0时长=0档，其余按最大日四分位取1-4档', () => {
  const H = 3600000, M = 60000;
  eq(core.heatLevel(0, 4 * H), 0);
  eq(core.heatLevel(30 * M, 4 * H), 1);    // 12.5% → 1
  eq(core.heatLevel(1 * H, 4 * H), 1);     // 恰 25% → 1
  eq(core.heatLevel(1.5 * H, 4 * H), 2);   // 37.5% → 2
  eq(core.heatLevel(2 * H, 4 * H), 2);     // 恰 50% → 2
  eq(core.heatLevel(3 * H, 4 * H), 3);     // 75% → 3
  eq(core.heatLevel(4 * H, 4 * H), 4);     // 100% → 4
  eq(core.heatLevel(5 * H, 4 * H), 4);     // 超过最大钳为 4
  eq(core.heatLevel(10 * M, 0), 4);        // 最大日为0但有记录 → 4（防除零）
});
t('workdayGap 工作日差：跳过周六日（2026-09-12 为周六）', () => {
  const D = (m, d) => new Date(2026, m - 1, d).getTime();
  eq(core.workdayGap(D(9, 12), D(9, 12)), 0);   // 同日
  eq(core.workdayGap(D(9, 11), D(9, 14)), 1);   // 周五→下周一：只有周一步入
  eq(core.workdayGap(D(9, 10), D(9, 14)), 2);   // 周四→下周一：周五+周一
  eq(core.workdayGap(D(9, 9), D(9, 16)), 5);    // 周三→下周三：5 个工作日
  eq(core.workdayGap(D(9, 12), D(9, 14)), 1);   // 周六→周一
  eq(core.workdayGap(D(9, 13), D(9, 14)), 1);   // 周日→周一
  eq(core.workdayGap(D(9, 14), D(9, 12)), 0);   // 倒序钳 0
});
t('settleFocusSession：结算聚焦时长时刷新 lastOpAt（未处理天数只认聚焦时长）', () => {
  const task = mkTask('doing', 'A', { lastOpAt: new Date(2026, 8, 8, 10, 0).getTime() });
  const s = mkState({ tasks: [task], focusSession: { taskId: task.id, startAt: 1000000 } });
  const r = core.settleFocusSession(s, 1000000 + 60000);
  eq(r.state.tasks[0].lastOpAt, 1060000);   // 刷新为结算时刻
});

console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
