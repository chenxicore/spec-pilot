import { DiscussionUserMessage } from "./ConversationMessageCopy";
import { WorkbenchButton } from "./antd-controls";
import { useEffect, useRef, useState } from "react";
import type { ConversationRecovery } from "../../../src/domain/project/conversation-run";
import { getConversationRecoveryHistory } from "./api";
import { ConversationRunCard } from "./ConversationRunCard";
import { MarkdownContent } from "./MarkdownContent";

export function useConversationRecoveryHistory(projectId: string | undefined, pending: boolean, currentRunId?: string) {
  const [history, setHistory] = useState<{ projectId?: string; items: ConversationRecovery[]; nextCursor?: string; error?: string }>({ items: [] });
  const [loading, setLoading] = useState(false);
  const epoch = useRef(0);
  async function load(before?: string) {
    const requestEpoch = ++epoch.current;
    if (!projectId) { setHistory({ items: [] }); return; }
    setLoading(true);
    try {
      const result = await getConversationRecoveryHistory(projectId, before);
      if (requestEpoch !== epoch.current) return;
      // Older Bridge versions may not expose this endpoint yet.
      if (!Array.isArray(result.items)) return;
      setHistory(previous => ({ projectId, items: before && previous.projectId === projectId ? [...new Map([...previous.items, ...result.items].map(item => [item.runId, item])).values()] : result.items, nextCursor: result.nextCursor }));
    } catch { if (requestEpoch === epoch.current) setHistory(previous => ({ ...(previous.projectId === projectId ? previous : { projectId, items: [] }), error: "未完成消息读取失败" })); }
    finally { if (requestEpoch === epoch.current) setLoading(false); }
  }
  useEffect(() => { void load(); return () => { epoch.current++; }; }, [projectId, pending, currentRunId]);
  const visible = history.projectId === projectId ? history : { items: [] };
  const controls = <>{visible.error && <p role="status">{visible.error} <WorkbenchButton type="button" className="ghost-button" disabled={loading} onClick={() => void load()}>重新读取</WorkbenchButton></p>}{visible.nextCursor && <WorkbenchButton type="button" className="ghost-button" disabled={loading} onClick={() => void load(visible.nextCursor)}>加载更早的未完成消息</WorkbenchButton>}</>;
  return { items: visible.items.filter(item => item.runId !== currentRunId), controls };
}

export function RecoveredConversationReply({ item, disabled, onRetry }: { item: ConversationRecovery; disabled: boolean; onRetry?: (item: ConversationRecovery) => void }) {
  const stopped = item.status === "canceled";
  return <div className="pending-project-reply" data-recovery-run={item.runId}>
    {item.run.interruptedMessages?.map((message, index) => <DiscussionUserMessage key={index} text={message} status="已引导至下一轮" />)}
    <DiscussionUserMessage text={item.message} status={new Date(item.createdAt).toLocaleString()} />
    <article className="discussion-stream-reply"><strong>SpecPilot</strong><ConversationRunCard run={item.run} failed={!stopped} label={stopped ? "已停止" : "未完成"} />
      {item.reply && <MarkdownContent text={item.reply} />}
      <p role="status">{stopped ? "本轮已停止" : item.error?.message || "本轮回复未完成"}</p>
      {onRetry && <WorkbenchButton type="button" className="ghost-button" disabled={disabled} onClick={() => onRetry(item)}>{stopped ? "继续这条消息" : "重试这条消息"}</WorkbenchButton>}
    </article>
  </div>;
}

export function mergeRecoveryTurns<T>(items: T[], recovered: ConversationRecovery[] | undefined, date: (item: T) => string | undefined) {
  return [...items.map(item => ({ type: "item" as const, item, at: date(item) || "" })), ...(recovered || []).map(item => ({ type: "recovery" as const, item, at: item.createdAt }))].sort((a, b) => a.at.localeCompare(b.at));
}
