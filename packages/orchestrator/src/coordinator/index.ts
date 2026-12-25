import { risk, readOnly } from './intent';
import { z } from 'zod';
import type { Role } from '../threads';
const step = z
  .object({
    role: z.enum(['execution', 'thinking', 'review']),
    depends: z.array(z.number().int().nonnegative()).max(3),
    goal: z.string().min(1).max(300).optional(),
  })
  .strict();
export const proposal = z
  .object({ high: z.boolean(), feature: z.boolean(), steps: z.array(step).min(1).max(4) })
  .strict()
  .refine(
    (p) =>
      p.steps.every((s, i) => s.depends.every((n) => n < i) && new Set(s.depends).size === s.depends.length),
    '依赖必须指向前序节点',
  );
export type Plan = z.infer<typeof proposal>;
export type Context = { unfinished?: boolean; active?: Role; failures?: number; threshold?: number };
const featureRequest = /新功能|新增功能|重构|并行|feature|refactor/i;
const redesign =
  /(?:界面|页面|布局|视觉|样式|外观|首页|ui|ux).{0,12}(?:丑|难看|不好看|改版|重做|优化|重新设计|设计|重构|美化|翻新|升级)|(?:重构|重做|改版|美化|设计|优化|重绘).{0,12}(?:界面|页面|布局|视觉|首页|ui|ux)|改版|redesign|ugly/i;
const planning = /先.*方案|方案.*实施|plan.*implement/i;
const write = /动手|实现|实施|落地|修改|改成|修复|修好|调整|改色|implement|fix|edit/i;
const parallel = /并行|parallel/i;
const review = /独审|审查|复核|\breview\b/i;
const continuation = /^(?:继续|再来一次|接着|续接|重试|同上|照旧|continue|resume|again|next)[吧。.!！\s]*$/i;

export function fast(text: string, c: Context = {}) {
  if ((c.failures ?? 0) >= (c.threshold ?? 2)) return 'rootCause';
  const message = text.trim();
  if (c.unfinished && /^(继续|接着|续接|重试|continue|resume)[吧。.!！\s]*$/i.test(message)) return 'resume';
  // Only explicit continuations can skip classification. A short new request can still change roles.
  if (c.active && continuation.test(message)) return c.active;
  if (
    c.active === 'thinking' &&
    /^(?:再详细点|展开说说|然后呢|还有呢|举个例子|说具体点)[吧。？?！!]*$/.test(message)
  )
    return c.active;
  if (
    c.active === 'execution' &&
    /^(?:再|稍微|再稍微)(?:深|浅|大|小|亮|暗|宽|窄)(?:一点|点)[吧。！!]*$/.test(message)
  )
    return c.active;
}
export function directPlan(text: string): Plan {
  return {
    high: risk.test(text),
    feature: featureRequest.test(text) || redesign.test(text),
    steps: [{ role: readOnly.test(text) ? 'thinking' : 'execution', depends: [] }],
  };
}
export function route(text: string, c: Context = {}): Plan {
  const path = fast(text, c);
  const high = risk.test(text);
  const visual = redesign.test(text);
  const feature = featureRequest.test(text) || visual;
  const chain = (...roles: Role[]) => ({
    high,
    feature,
    steps: roles.map((role, i) => ({ role, depends: i ? [i - 1] : [] })),
  });
  if (path === 'rootCause') return chain('thinking', 'execution');
  if (path && path !== 'resume') return chain(path);
  if (readOnly.test(text)) return chain('thinking');
  if (planning.test(text) || visual) return chain('thinking', 'execution', 'review');
  if (review.test(text)) return chain('review');
  if (!write.test(text) && /架构|architecture|[?？]\s*$/i.test(text)) return chain('thinking');
  if (parallel.test(text)) {
    const [a, b] = text.split(/和|与|以及|\band\b/i);
    return {
      high,
      feature: true,
      steps: [
        { role: 'execution', depends: [], goal: a },
        { role: 'execution', depends: [], goal: b || '第二个独立分支' },
      ],
    };
  }
  if (high) return chain('thinking', 'execution', 'review');
  return chain('execution');
}
export class SemanticCoordinator {
  constructor(private suggest: (prompt: string) => Promise<string>) {}
  async plan(text: string, ctx: Context) {
    const base = route(text, ctx);
    if (fast(text, ctx)) return base;
    const raw = await this.suggest(
      '只读路由。禁用工具，只返回 JSON {high:boolean,feature:boolean,steps:[{role:"thinking"|"execution"|"review",depends:number[],goal?:string}]}。1~4 节点，依赖只填前序下标。咨询只用 thinking。用户请求：' +
        JSON.stringify(text),
    );
    const plan = proposal.parse(JSON.parse(raw));
    // Suggestions must preserve explicit roles, dependency chains and the high-risk gate.
    if (base.high || base.steps.length !== 1 || base.steps[0].role !== 'execution') return base;
    if (write.test(text) && !plan.steps.some((s) => s.role === 'execution')) return base;
    return { ...plan, feature: base.feature || plan.feature };
  }
}
