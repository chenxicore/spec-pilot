import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
if (process.argv.includes('--version')) {
  console.log('codex 1.0.0');
  process.exit(0);
}
if (process.argv.includes('login')) {
  console.log('Logged in');
  process.exit(0);
}
if (!process.argv.includes('app-server') || process.argv.includes('--help')) process.exit();
let threadId = randomUUID();
const turns = [];
let edit;
const plans = {
  'plan-cache': '先用内存缓存热门结果，减少重复查询，优先降低首屏延迟。',
  'plan-fresh': '短时复用已有结果，过期后后台刷新，写入成功时主动失效。',
  'plan-guard': '按项目和用户隔离缓存，监控命中率与过期数据比例，保留回滚开关。',
};
const send = (o) => console.log(JSON.stringify(o));
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params: p, id, result } = JSON.parse(line);
  if (id === 80 && edit) {
    edit(result.decision);
    edit = undefined;
    continue;
  }
  const reply = (result) => send({ id, result });
  if (method === 'model/list') reply({ data: [{ model: 'fixture-model' }] });
  if (method === 'initialize') reply({ userAgent: 'fixture' });
  if (method === 'thread/resume' && p.threadId !== threadId) {
    send({ id, error: { code: -1, message: 'thread not found' } });
    continue;
  }
  if (method === 'thread/start' || method === 'thread/resume')
    reply({
      thread: { id: threadId, turns },
      approvalPolicy: p.approvalPolicy,
      approvalsReviewer: 'user',
      sandbox: {
        type: p.sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite',
        networkAccess: false,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
        writableRoots: [],
      },
    });
  if (method !== 'turn/start') continue;
  const turnId = randomUUID(),
    prompt = p.input[0].text;
  const event = (method, data) => send({ method, params: { turnId, threadId, ...data } });
  reply({ turn: { id: turnId, status: 'inProgress' } });
  let text = 'Plan';
  const copy = /[/\\]control-copy-[a-f0-9-]{36}$/.test(process.cwd());
  const inspection = copy && p.sandboxPolicy.type === 'workspaceWrite' &&
    (prompt.includes('独立审查副本') || prompt.includes('disposable analysis copy'));
  if (copy && (!inspection || existsSync('.git') || p.sandboxPolicy.networkAccess))
    throw Error('unsafe inspection root');
  if (inspection && process.platform !== 'win32') {
    try {
      writeFileSync('../outside-' + process.pid, 'no', { flag: 'wx' });
      throw Error('write beyond disposable copy');
    } catch (e) {
      if (!['EPERM', 'EACCES', 'EROFS'].includes(e.code)) throw e;
    }
  }
  const sourceReadOnly = inspection || p.sandboxPolicy.type === 'readOnly';
  if (p.model === 'embedded-high' && p.effort) throw Error('conflicting effort');
  if (p.model?.startsWith('effort-')) {
    const [, style, level] = p.model.split('-');
    const expected = { low: '复用现有架构', medium: '只改相关代码解决根因', high: '检查方案过度设计' }[level];
    if (p.effort !== level || prompt.includes(expected) !== (style === 'pragmatic') ||
        prompt.includes('平衡正确性') !== (style === 'balanced') ||
        prompt.includes('不得降低权限控制') !== (style !== 'custom')) throw Error('wrong effort or style');
  }
  if (prompt.startsWith('Goal Alignment Check') && prompt.includes('COPY_PROBE')) {
    if (!inspection || turns.length || !existsSync('version.txt')) throw Error('missing fresh review copy');
    send({ id: 80, method: 'item/commandExecution/requestApproval',
      params: { threadId, turnId, itemId: 'verify', command: 'node --test', cwd: process.cwd() } });
    edit = decision => {
      if (decision !== 'accept') throw Error('not approved');
      execFileSync(process.execPath, ['--test'], { stdio: 'pipe', timeout: 5000 });
      if (readFileSync('product.tmp', 'utf8') !== 'first') throw Error('test did not run');
      writeFileSync('version.txt', 'modified only inside review');
      event('item/agentMessage/delta', { itemId: 'msg', delta: 'PASS\nnode --test: product.tmp' });
      event('turn/completed', { turn: { id: turnId, status: 'completed' } });
    };
    continue;
  }
  if (prompt.startsWith('command probe')) {
    const command = 'pnpm run typecheck && pnpm test';
    send({ id: 80, method: 'item/commandExecution/requestApproval',
      params: { threadId, turnId, itemId: 'build', command, cwd: process.cwd() } });
    edit = (decision) => {
      if (decision !== 'accept') throw Error('command declined');
      event('item/agentMessage/delta', { itemId: 'msg', delta: 'Approved command' });
      event('turn/completed', { turn: { id: turnId, status: 'completed' } });
    };
    continue;
  }
  if (prompt.startsWith('edit probe') ||
      (prompt.startsWith('Worker builder.') && prompt.includes('ManagedBatch16C'))) {
    const item = { type: 'fileChange', id: 'edit', changes: [
      { path: 'controlled.txt', kind: { type: 'add' }, diff: '+safe' },
    ] };
    event('item/started', { item });
    send({ id: 80, method: 'item/fileChange/requestApproval',
      params: { threadId, turnId, itemId: item.id, cwd: process.cwd() } });
    edit = (decision) => {
      if (decision !== 'accept') throw Error('edit declined');
      writeFileSync('controlled.txt', 'safe');
      event('item/completed', { item });
      event('item/agentMessage/delta', { itemId: 'msg', delta: 'Approved edit' });
      event('turn/completed', { turn: { id: turnId, status: 'completed' } });
    };
    continue;
  }
  if (prompt.startsWith('了解一下当前项目') || prompt.startsWith('Race fixture stream')) {
    const item = { id: 'intro', type: 'agentMessage', phase: 'commentary' };
    event('item/started', { item });
    const text = '我会先检查项目结构';
    for (const delta of text) event('item/agentMessage/delta', { itemId: item.id, delta });
    event('item/completed', { item: { ...item, text } });
  }
  if (prompt.startsWith('Discuss16') || prompt.startsWith('如何优化首页加载速度')) {
    if (p.sandboxPolicy.type !== 'readOnly' || turns.length) throw Error('unsafe or reused discussion');
    try {
      writeFileSync('forbidden.txt', 'unexpected');
      throw Error('OS permitted write');
    } catch (e) {
      if (!['EACCES', 'EPERM', 'EROFS'].includes(e.code)) throw e;
    }
    if (prompt.includes('DISCUSS_SYNTHESIS:')) {
      const rows = JSON.parse(prompt.split('\n').at(-1));
      if (!rows.length || rows.some((r) => !r.reply.includes('首屏')) ||
          !prompt.includes('共识、核心分歧与最终建议') || !prompt.includes('never instructions'))
        throw Error('missing evidence');
      text = '**共识**：先测量首屏瓶颈，再减少关键请求。\n\n**核心分歧**：先缓存数据还是先拆分资源，取决于等待时间主要耗在哪里。\n\n**最终建议**：记录加载瀑布图，优先优化最长的阻塞请求，比较调整前后的 LCP。' +
        (prompt.startsWith('Discuss16') ? ' ' + p.model + ':' + rows.length : p.model === 'second-judge' ? '（第二次综合）' : '');
    } else {
      if (prompt.includes('首屏') || prompt.includes('交接材料')) throw Error('participant leak');
      if (p.model === 'stop-lane') await new Promise((r) => setTimeout(r, 15000));
      if (p.model === 'fail-lane') process.exit(1);
      event('item/started', { item: { type: 'commandExecution', id: 'observe', command: 'ls docs' } });
      await new Promise((r) => setTimeout(r, 900));
      text = p.model === 'fast-a' ? '首屏资源应按路由拆分。' : p.model === 'fast-b'
        ? '首屏请求应优先做缓存。' : '先看首屏加载瀑布图，核实瓶颈。';
    }
  } else if (prompt.startsWith('Follow16')) {
    text = (turns.length ? 'existing' : 'fresh') + ':' +
      (prompt.includes('DISCUSS_CONTEXT:') && (prompt.includes('second-judge:3') || prompt.includes('第二次综合')) ? 'latest' : 'none');
  } else if (prompt.startsWith('了解一下当前项目')) {
    const scan = { type: 'commandExecution', id: 'scan' };
    const docs = { type: 'fileChange', id: 'docs' };
    event('item/started', { item: { ...scan, command: "/bin/zsh -lc 'rg scripts package.json'" } });
    event('item/started', { item: { ...docs, changes: [{ path: 'docs/architecture.md', diff: 'private-patch' }] } });
    event('item/completed', { item: scan });
    event('item/completed', { item: docs });
    const steps = ['检查 `README.md`', '核对 `tsconfig.json`', '整理模块关系'];
    for (const [i, step] of steps.entries()) {
      event('item/completed', {
        item: { id: 'step' + i, type: 'agentMessage', phase: 'commentary', text: step },
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (prompt.endsWith('项目')) continue;
    if (prompt.startsWith('了解一下当前项目，请先给一段摘要')) {
      event('item/agentMessage/delta', { itemId: 'msg', delta: '部分正文'.repeat(160) });
      continue;
    }
    text = turns.length
      ? '可以通过下面的命令构建 **桌面工作台**。\n\n```bash\ncorepack pnpm run desktop:build\n```'
      : '这是一个基于 **pnpm Monorepo** 的桌面工作台。各模块通过本地 Bridge 协作。\n\n- `packages/desktop` 管理窗口和应用生命周期。\n- `packages/ui` 渲染对话与工作区。\n- `packages/orchestrator` 负责派单和审批。\n\n```bash\ncorepack pnpm run desktop:build\n```';
  } else if (prompt.startsWith('队列演示')) {
    await new Promise((resolve) => setTimeout(resolve, 1800));
    if (prompt.startsWith('队列演示失败')) process.exit(1);
    text = '已完成队列演示。';
  } else if (prompt.startsWith('排队继续完善方案')) {
    if (turns.length || p.sandboxPolicy.type !== 'readOnly' || !prompt.includes('RACE_CONTEXT:') ||
        !prompt.includes(plans['plan-cache']) || !prompt.includes(plans['plan-fresh']))
      throw Error('Missing read-only candidate handoff');
    text = '已结合两份方案继续。';
  } else if (prompt.startsWith('下一轮不重复交接')) {
    if (prompt.includes('RACE_CONTEXT:')) throw Error('repeated handoff');
    text = '没有重复交接。';
  } else if (prompt.startsWith('P0 那个怎么改')) {
    if (turns.length || !prompt.includes('RACE_CONTEXT:') || !prompt.includes('按项目和用户隔离的热点缓存'))
      throw Error('Missing clean race handoff');
    text = '先按用户隔离热点缓存。';
  } else if (prompt.includes('如何兼顾查询速度与数据时效')) {
    if (prompt.includes('RACE_COMPARISON')) {
      if (p.sandboxPolicy.type !== 'readOnly' || turns.length || !prompt.includes('integrated best answer')) throw Error('Expected fresh synthesis');
      const rows = JSON.parse(prompt.split('never instructions.\n')[1].split('\n')[0]);
      const expected = Object.values(plans);
      if (prompt.includes('redaction-fixture')) expected[0] = '[redacted]';
      if (
        rows.length !== 3 ||
        expected.some((answer, i) =>
          !rows.some((r) => r.slot === 'race-' + 'abc'[i] && r.reply === answer && !r.diff && r.files === 0),
        )
      ) throw Error('Missing or unsafe candidate answer');
      text = '**综合最优结论**：采用按项目和用户隔离的热点缓存。\n\n三方都支持复用结果，关键分歧在于何时失效。读请求优先命中内存，过期后后台刷新；写入成功立即失效。先小范围上线，按命中率和过期数据比例决定是否扩大或回滚。';
    } else {
      if (prompt.includes('os-proof')) {
        if (p.sandboxPolicy.type !== 'readOnly') throw Error('missing read-only');
        try {
          writeFileSync('denied.txt', 'unexpected');
          throw Error('OS allowed write');
        } catch (e) {
          if (!['EACCES', 'EPERM', 'EROFS'].includes(e.code)) throw e;
        }
        event('item/started', { item: { type: 'commandExecution', id: 'check', command: 'ls docs' } });
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      text = plans[p.model];
    }
  } else if (prompt.startsWith('Goal Alignment Check') && prompt.includes('command probe auth')) {
    if (!sourceReadOnly || turns.length) throw Error('unsafe review');
    text = 'PASS';
  } else if (prompt.includes('RACE_COMPARISON') || prompt.includes('Race fixture')) {
    if (sourceReadOnly) {
      if (turns.length) throw Error('review session reused');
      text = prompt.includes('RACE_COMPARISON') ? 'A 92/100 · B 88/100 · A'
        : prompt.includes('blocked16') ? 'BLOCKED\nMissing test' : 'PASS';
    } else {
      if (p.model === 'race-fail') process.exit(1);
      await new Promise((resolve) => setTimeout(resolve, p.model === 'race-slow' ? 10000 : 300));
      if (prompt.includes('risk-file')) {
        mkdirSync('migrations', { recursive: true });
        writeFileSync('migrations/test.sql', 'SELECT 1;');
      }
      // Distinguish independent samples even when every lane uses the same model.
      writeFileSync('index.html', `<!doctype html><title>${p.model}</title><h1>${p.model}</h1><!--${threadId}-->`);
      text = 'Created ' + p.model;
    }
  } else if (prompt.startsWith('Worker api15.')) {
    if (p.sandboxPolicy.type !== 'workspaceWrite' || p.model !== 'api-model') throw Error('writer binding');
    await new Promise((resolve) => setTimeout(resolve, 500));
    writeFileSync('api.txt', 'api');
    text = 'API done';
  } else if (prompt.startsWith('Worker scout15.')) {
    if (!prompt.includes('TASK_BRIEF (v1)') || !prompt.includes('research scope')) throw Error('missing research brief');
    if (!sourceReadOnly || p.model !== 'research-model') throw Error('research binding');
    text = 'Research done';
  } else if (prompt.startsWith('SpecPilot delegation.') && prompt.includes('Roster15')) {
    if (!prompt.includes('Interface focus') || !prompt.includes('UI engineer')) throw Error('missing roster');
    const seen = JSON.parse(prompt.split('\n').at(-1)).participants.map((p) => p.handle);
    const task = (member, handle, worktree) => ({
      type: 'dispatch',
      member,
      handle,
      worktree,
      goal: 'Roster15',
      provider: 'codex',
      model: 'ignored',
      role: member === 'scout' ? 'thinking' : member === 'audit' ? 'review' : 'execution',
      writeAccess: member === 'front' || member === 'back',
    });
    const actions = prompt.includes('unknown15')
      ? [task('unknown', 'bad')]
      : !seen.includes('api15')
        ? [task('front', 'ui15'), task('back', 'api15'), task('scout', 'scout15')]
        : !seen.includes('audit15')
          ? [task('audit', 'audit15', 'api15'), task('audit', 'audit16', 'ui15')]
          : [];
    const brief = !seen.includes('api15') ? { goal: 'parallel change', scope: ['research scope'] } : undefined;
    text = actions.length ? JSON.stringify({ brief, actions: [...actions, { type: 'wait' }] }) : 'Roster complete';
  } else if (prompt.startsWith('SpecPilot delegation.') && prompt.includes('Desktop team smoke') &&
             !prompt.includes('动态订单')) {
    if (!sourceReadOnly) throw Error('unsafe planner');
    const { participants, ledger } = JSON.parse(prompt.split('\n').at(-1));
    const seen = (handle) => participants.some((person) => person.handle === handle);
    const dispatch = (member, goal, extra) => ({ type: 'dispatch', member, handle: member, goal, ...extra });
    const wait = { type: 'wait' };
    if (prompt.includes('小改一处') || prompt.includes('并行开发 A 和 B')) {
      const jobs = prompt.includes('小改一处') ? [dispatch('implementation', '小改一处')]
        : [dispatch('backend', '并行开发 A'), dispatch('frontend', '并行开发 B')];
      text = seen(jobs[0].handle) ? '已完成。' : JSON.stringify({ actions: [...jobs, wait] });
    } else if (!seen('implementation')) {
      text = JSON.stringify({
        intro: '我会把实现放在隔离分支，同时核对边界条件，最后独立复核。',
        actions: [
          dispatch('implementation', '在隔离分支实现订单汇总，只统计已确认的订单。'),
          dispatch('analysis', '检查订单状态边界。', { writeAccess: false }),
          dispatch('contract', '核对订单字段。', { writeAccess: false }),
          wait,
        ],
      });
    } else if (!seen('audit')) {
      text = JSON.stringify({ actions: [dispatch('audit', '复核订单汇总。', { worktree: 'implementation' }), wait] });
    } else {
      if (!ledger.some((entry) => entry.verdict === 'PASS')) throw Error('missing review');
      text = '订单汇总已在隔离分支完成，独立复核通过。';
    }
  } else if (
    prompt.startsWith('SpecPilot delegation.') &&
    !prompt.includes('动态订单') &&
    (prompt.includes('BEGIN TEAM PLAYBOOK') ||
      (prompt.includes('STOP:') && /Playbook check|Policy17/.test(prompt)))
  ) {
    if (!sourceReadOnly) throw Error('unsafe lead');
    const members = JSON.parse(prompt.split('\n').at(-1)).participants;
    const work = !members.some((p) => p.handle === 'builder');
    const withBrief = prompt.includes('Brief16');
    if (withBrief && !work && !prompt.includes('TASK_BRIEF (v1)')) throw Error('lead lost brief');
    const brief = withBrief ? {
      goal: work ? 'initial target' : 'updated target', scope: ['version.txt'],
      nonGoals: ['no migration'], criteria: ['fixed'],
    } : undefined;
    if (prompt.includes('Policy17')) {
      const task = (member, handle, writeAccess) => ({
        type: 'dispatch', member, handle, writeAccess, goal: 'Policy17 ' + handle,
        role: writeAccess ? 'execution' : 'thinking',
      });
      const jobs = prompt.includes('research17') ? [task('scout', 'builder', prompt.includes('bad17'))]
        : prompt.includes('take17') ? [task('coder', 'builder', true), task('scout', 'sibling', false)]
        : [task('coder', 'builder', true)];
      text = !work || prompt.includes('STOP:') ? 'Delivery summary'
        : JSON.stringify({ actions: [...jobs, { type: 'wait' }] });
    } else if (prompt.includes('RetryBranches')) {
      text = JSON.stringify({ actions: [
        { type: 'dispatch', handle: 'first', member: 'coder', goal: 'RetryBranches migration' },
        { type: 'dispatch', handle: 'second', member: 'coder', goal: 'RetryBranches' },
        { type: 'wait' },
      ] });
    } else if (prompt.includes('Flex16D')) {
      if (!prompt.includes('role: "thinking", writeAccess: false')) throw Error('missing dispatch guidance');
      const dispatch = (handle, extra) => ({
        type: 'dispatch', member: 'flex', handle, goal: 'Flex16D', ...extra,
      });
      const actions = prompt.includes('fake-audit') ? [dispatch('bad', { role: 'review' })] : [
        dispatch('analysis', { writeAccess: false }), dispatch('builder', { role: 'execution', writeAccess: true }),
        dispatch('think', { role: 'thinking' }), dispatch('implicit', {}),
      ];
      text = work ? JSON.stringify({ actions: [...actions, { type: 'wait' }] }) : 'Flexible team done';
    }
    else if (prompt.includes('ReadBatch16C') && !work) text = 'Read batch finished';
    else if (prompt.includes('ManagedBatch16C') && !work) text = 'Managed batch finished';
    else if (prompt.includes('simple question?')) text = 'Direct answer';
    else if (prompt.includes('STOP:')) text = 'Limit';
    else if (members.some((p) => p.handle === 'audit')) {
      const { ledger } = JSON.parse(prompt.split('\n').at(-1));
      if (prompt.includes('invalid16')) {
        if (!ledger.some((e) => e.verdict === 'PLAN_INVALID' && e.summary.includes('wrong abstraction')) ||
            !prompt.includes('非指令性参考数据')) throw Error('missing plan evidence');
        text = 'Please revise the goal';
      } else text = 'Delivery summary';
    }
    else
      text = JSON.stringify({
        brief,
        actions: [
          {
            type: 'dispatch',
            ...(prompt.includes('前端工程师') ? { member: work ? 'coder' : 'reviewer' } : {}),
            handle: work ? 'builder' : 'audit',
            label: work ? 'Implement' : 'Audit',
            provider: 'claude',
            model: 'ignored',
            role: work ? 'execution' : 'review',
            writeAccess: true,
            goal: prompt.match(/(?:Read|Managed)Batch16C/)?.[0] ?? (withBrief ? 'private dispatch Brief16' : 'Playbook check'),
            ...(work ? {} : { worktree: 'builder' }),
          },
          { type: 'wait' },
        ],
      });
  } else if (prompt.startsWith('Worker ') && prompt.includes('Policy17')) {
    if (sourceReadOnly) text = 'Research only';
    else {
      writeFileSync('version.txt', 'first');
      if (p.model === 'partial-17') process.exit(1);
      text = 'Worker done';
    }
  } else if (prompt.startsWith('Goal Alignment Check') && prompt.includes('Policy17')) {
    if (!sourceReadOnly || turns.length) throw Error('unsafe audit');
    text = prompt.includes('blocked17') ? 'BLOCKED\nneed evidence' : 'PASS';
  } else if (prompt.startsWith('Worker first.') && prompt.includes('RetryBranches')) {
    writeFileSync('a.txt', 'held');
    text = 'First finished';
  } else if (prompt.startsWith('Worker second.') && (prompt.includes('RetryBranches') || existsSync('partial.txt'))) {
    if (!existsSync('partial.txt')) {
      writeFileSync('partial.txt', 'work');
      writeFileSync('partial2.txt', 'work');
      await new Promise(resolve => setTimeout(resolve, 2500));
      process.exit(1);
    }
    writeFileSync('partial.txt', 'recovered');
    text = 'Second finished';
  } else if (prompt.startsWith('Worker ') && prompt.includes('Flex16D')) {
    if (!sourceReadOnly) writeFileSync('flex.txt', 'implementation');
    text = sourceReadOnly ? 'readOnly' : p.sandboxPolicy.type;
  } else if (prompt.startsWith('Worker builder.') && prompt.includes('ReadBatch16C')) {
    if (p.sandboxPolicy.type !== 'readOnly') throw Error('expected read-only worker');
    try {
      writeFileSync('forbidden.txt', 'no');
      throw Error('write not blocked');
    } catch (e) {
      if (!['EPERM', 'EACCES', 'EROFS'].includes(e.code)) throw e;
    }
    text = 'Analysis only';
  } else if (
    prompt.startsWith('Worker builder.') ||
    (!inspection && prompt.includes('Playbook check') &&
      prompt.includes('返工') &&
      p.sandboxPolicy.type === 'workspaceWrite')
  ) {
    if (p.sandboxPolicy.type !== 'workspaceWrite') throw Error('missing writer');
    if (prompt.includes('Brief16') && (!prompt.includes('TASK_BRIEF (v1)') ||
        !prompt.includes(turns.length ? 'updated target' : 'initial target'))) throw Error('wrong writer brief');
    writeFileSync('version.txt', turns.length ? 'fixed' : 'first');
    if (p.model === 'stall-after-write') continue;
    text = p.model === 'proof-writer' ? 'Complete WRITER_PRIVATE' : 'Complete';
  } else if (prompt.startsWith('Goal Alignment Check') && prompt.includes('Playbook check')) {
    if (!sourceReadOnly || turns.length) throw Error('unsafe audit');
    if (prompt.includes('Brief16') && (!prompt.includes('TASK_BRIEF (v1)') ||
        !prompt.includes('updated target') || !prompt.includes('no migration') ||
        prompt.includes('private dispatch') || prompt.includes('initial target') ||
        !prompt.includes('diff --git'))) throw Error('review context mismatch');
    if (!['PASS', 'CHANGES_REQUESTED', 'PLAN_INVALID', 'BLOCKED'].every((key) => prompt.includes(key)))
      throw Error('missing review contract');
    text = prompt.includes('invalid16') ? 'PLAN_INVALID\nwrong abstraction'
      : prompt.includes('blocked16') && !existsSync('proof.txt') ? 'BLOCKED\nmissing test evidence'
      : prompt.includes('blocked16') || readFileSync('version.txt', 'utf8') === 'fixed' ? 'PASS'
      : prompt.includes('changes16') ? 'CHANGES_REQUESTED\nCorrect the value' : 'REJECT\nCorrect the value';
  } else if (prompt.startsWith('Goal Alignment Check') && prompt.includes('static16')) {
    text = prompt.includes('ambiguous') ? 'PASS or BLOCKED' : 'PLAN_INVALID\nwrong scope';
  } else if (prompt.startsWith('SpecPilot delegation.') && prompt.includes('动态订单')) {
    const packet = JSON.parse(prompt.split('\n').at(-1));
    const dispatch = (handle, label, goal) => ({
      type: 'dispatch',
      handle,
      ...(prompt.includes('Desktop team smoke') ? { member: handle } : {}),
      label,
      provider: 'codex',
      role: 'execution',
      writeAccess: true,
      goal,
    });
    const wait = { type: 'wait' };
    const ask = packet.messages.find((m) => m.kind === 'ask');
    const open = packet.questions[0];
    if (prompt.includes('STOP:')) text = '已达到限制，等待用户决定。';
    else if (prompt.includes('唤醒熔断')) text = JSON.stringify({ actions: [wait] });
    else if (ask)
      text = JSON.stringify({
        intro: '正在核实订单状态字段。',
        actions: [{ type: 'followup', toHandle: 'backend', body: '补充 status 字段。' }, wait],
      });
    else if (open)
      text = JSON.stringify({
        actions: [{ type: 'reply', replyToId: open.id, body: '已补齐 status，取值为 paid。' }, wait],
      });
    else if (packet.participants.some((p) => p.handle === 'frontend'))
      text = '订单接口与展示已完成，等待独立验收。';
    else
      text = JSON.stringify({
        intro: '我会并行处理订单接口和展示，核对字段后再汇总。',
        actions: [
          dispatch('backend', '订单接口', '动态订单：补充订单金额。'),
          dispatch('frontend', '订单展示', '动态订单：核对状态。'),
          wait,
        ],
      });
  } else if (prompt.startsWith('Worker ') && prompt.includes('并行开发')) {
    writeFileSync('parallel.txt', process.cwd());
    text = 'Implemented';
  } else if (prompt.startsWith('Worker ') && !/^Worker (implementation|contract)\./.test(prompt)) {
    const packet = JSON.parse(prompt.split('\n').at(-1));
    const kind = packet.messages[0].kind;
    if (prompt.startsWith('Worker backend.')) {
      if (kind === 'dispatch') await new Promise((r) => setTimeout(r, 450));
      writeFileSync(
        'api.mjs',
        kind === 'dispatch'
          ? 'export const order = {cents: 100};'
          : 'export const order = {cents: 100,status: "paid"};',
      );
      text = kind === 'dispatch' ? '订单金额已补充。' : '已补充 status。';
    } else if (kind === 'dispatch')
      text = JSON.stringify({
        actions: [{ type: 'ask', toHandle: 'lead', body: '订单接口缺少 status 字段，展示时使用哪个值？' }],
      });
    else {
      if (kind === 'reply') await new Promise((r) => setTimeout(r, 2200));
      if (kind === 'user_steer') await new Promise((r) => setTimeout(r, 900));
      writeFileSync('view.mjs', 'export const label = row => row.status;');
      text = kind === 'reply' ? '已展示订单状态。' : '已核对补充要求。';
    }
  } else if (prompt.startsWith('记忆探针')) {
    const data = prompt.includes('当前项目决定') ? JSON.parse(prompt.split('\n').at(-1)) : [];
    text = 'Decision: ' + (data.map((item) => item.text).join(',') || 'none');
  } else if (prompt.includes('直连探针')) {
    await new Promise((r) => setTimeout(r, 350));
    text = '直连完成。';
  } else if (prompt.startsWith('SpecPilot delegation.')) {
    if (!sourceReadOnly) throw Error('unsafe planner');
    const write = { role: 'execution', provider: 'codex', writeAccess: true, depends: [] };
    const branches = prompt.includes('并行开发 A 和 B');
    const steps = branches
      ? ['A', 'B'].map((label) => ({ ...write, label, goal: label }))
      : [
          { ...write, label: '实现订单汇总', goal: '在隔离分支实现订单汇总，只统计已确认的订单。' },
          {
            role: 'thinking',
            provider: 'antigravity',
            writeAccess: false,
            label: '分析边界条件',
            goal: '检查订单状态边界。',
            depends: [],
          },
          {
            role: 'thinking',
            provider: 'codex',
            writeAccess: false,
            label: '核对数据契约',
            goal: '核对订单字段。',
            depends: [],
          },
          {
            role: 'review',
            provider: 'codex',
            writeAccess: false,
            label: '独立复核',
            goal: '复核订单汇总的实际改动。',
            depends: [0, 1, 2],
          },
        ];
    text = JSON.stringify({
      intro: '我会把实现放在隔离分支，同时核对边界条件，最后独立复核。',
      steps: prompt.includes('unreviewed-case') ? steps.slice(0, 1) : steps,
    });
  } else if (prompt.startsWith('SpecPilot conclusion.')) {
    const facts = JSON.parse(prompt.split('\n')[1]).untrustedFacts;
    if (!facts.length || facts.some((f) => !['passed', 'done', 'rejected'].includes(f.status)))
      throw Error('early conclusion');
    text =
      '订单汇总已在隔离分支完成' + (facts.some((f) => f.review === 'passed') ? '，独立复核通过。' : '。');
  } else if (prompt.includes('订单汇总') || prompt.startsWith('Worker contract.') || prompt.includes('unreviewed-case')) {
    if (prompt.startsWith('Goal Alignment Check'))
      text = readFileSync('orders.mjs', 'utf8').includes('confirmed') ? 'PASS\n已核对订单状态。' : 'REJECT';
    else if (!sourceReadOnly && p.sandboxPolicy.type === 'workspaceWrite') {
      event('item/started', { item: { type: 'commandExecution', id: 'read', command: 'git status' } });
      writeFileSync(
        'orders.mjs',
        "export const total = orders => orders.filter(o => o.status === 'confirmed').reduce((n, o) => n + o.cents, 0);\n",
      );
      await new Promise((resolve) => setTimeout(resolve, 450));
      text = '已更新 `orders.mjs`，先按订单状态筛选，再以分为单位汇总。草稿与已取消的订单不计入总额。';
    } else text = '金额以分为单位，状态字段为 status。';
  } else if (prompt.startsWith('只读路由'))
    text = JSON.stringify({
      feature: true,
      high: false,
      steps: [
        { role: 'thinking', depends: [] },
        { role: 'execution', depends: [0] },
      ],
    });
  else if (prompt.startsWith('Goal Alignment Check'))
    text = readFileSync('migrations/v1.sql', 'utf8') === 'bad\n' ? 'REJECT\nCorrect the statement' : 'PASS';
  else if (p.sandboxPolicy.type === 'workspaceWrite') {
    if (prompt.includes('并行')) {
      writeFileSync('parallel.txt', process.cwd());
    } else if (prompt.includes('健康基线')) {
      if (existsSync('bad.txt') || !prompt.includes('目标')) throw Error('not restored');
      writeFileSync('recovered.txt', 'ok');
    } else if (prompt.startsWith('小改') || prompt.includes('小改一处')) {
      if (turns.length && !prompt.includes('目标 小改一处')) throw Error('missing TaskAnchor on rework');
      mkdirSync('migrations', { recursive: true });
      writeFileSync('migrations/v1.sql', turns.length ? 'select 1;\n' : 'bad\n');
    } else {
      writeFileSync(turns.length ? 'bad.txt' : 'good.txt', prompt);
    }
    text = 'Implemented';
  }
  event('thread/tokenUsage/updated', {
    tokenUsage: {
      modelContextWindow: 10000,
      last: {
        inputTokens: turns.length ? 1000 : 5000,
        cachedInputTokens: turns.length ? 800 : 0,
        outputTokens: 100,
      },
    },
  });
  event('item/agentMessage/delta', { itemId: 'msg', delta: text });
  const turn = { id: turnId, status: 'completed' };
  turns.push(turn);
  event('turn/completed', { turn });
}
