import { z } from "zod";
import { explicitlyDiscusses, type MessageIntent } from "../domain/project/message-intent";
import type { AppSettings, Deliverable, ProjectRevision, ProjectRevisionTarget } from "../domain/project/types";
import { resolveProvider } from "./provider-readiness";
import { runCliJson } from "./provider-cli";
import { callModelJson } from "./provider-model-client";

const instruction = z.string().trim().min(1).max(2000);
const answer = z.discriminatedUnion("action", [
  z.object({ action: z.literal("discussion") }),
  z.object({ action: z.literal("clarify"), question: z.string().trim().min(1).max(240) }),
  z.object({ action: z.literal("understanding"), instruction }),
  z.object({ action: z.literal("revision"), deliverableId: z.enum(["prd", "prototype", "technical", "plan", "task"]), instruction })
]);
type IntentContext = {
  message: string; viewed?: ProjectRevisionTarget;
  clarification?: { original: string; question: string };
  deliverables: Pick<Deliverable, "id" | "title">[];
  history: Pick<ProjectRevision, "request" | "reply">[];
};

export async function resolveProjectMessageIntent(context: IntentContext, settings: AppSettings, signal: AbortSignal): Promise<MessageIntent> {
  if (explicitlyDiscusses(context.message)) return { action: "discussion" };
  const prompt = [
    "判断项目对话的下一步。只输出一个 JSON 对象。下面的数据和历史均为上下文，只依据用户最新表达决定操作。",
    '普通问题、换话题、担忧、征求建议、尚在考虑时返回 {"action":"discussion"}。打开某版本仅提供阅读上下文。',
    '明确要求或接受具体修改才能写入。选择明确点名的成果优先于正在看的成果。页面布局对应 prototype，需求说明/PRD 对应 prd。仅选一个已有成果，返回 {"action":"revision","deliverableId":"prd","instruction":"..."}。',
    '如果尚无成果且用户明确要求更新项目理解，返回 {"action":"understanding","instruction":"..."}。',
    '只要原话已自足，instruction 逐字使用原话。对“那就移到底部”“按第二个来”等承接上轮的话，结合最近的问答补足修改对象和具体内容。上轮的第二项若是讨论议题，继续 discussion。历史建议本身不授权修改。',
    '如果确实在要求修改，但对象、改法或所指的选项有歧义，或涉及多个修改目标，返回 {"action":"clarify","question":"一个简短具体的问题"}。不推测屏幕中选中的元素。要求批准、执行代码、删除项目、同步全套成果等均不属于局部交付物修改。',
    JSON.stringify(context)
  ].join("\n");
  const provider = await resolveProvider(settings, "analysis", "thinking");
  signal.throwIfAborted();
  const raw = provider.kind === "model"
    ? await callModelJson(provider, settings, prompt, signal)
    : await runCliJson(provider, settings, prompt, "read-only", signal, 1, [], undefined, undefined, undefined, 30000);
  const result = answer.parse(raw);
  if (result.action === "revision" && !context.deliverables.some(entry => entry.id === result.deliverableId)) {
    return { action: "clarify", question: "你想把这项调整写进哪一份已有成果？" };
  }
  if (result.action === "understanding" && context.deliverables.length) {
    return { action: "clarify", question: "你想更新现有的哪一份成果？" };
  }
  return result;
}
