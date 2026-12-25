import type { ConversationFollowup } from "./conversation-followups";
import { WorkspaceToolApproval } from "./WorkspaceToolApproval";
import { workspaceAgentCapabilities } from "../../../src/domain/project/workspace-agent-capabilities";
import { ProjectMemoryPanel } from "./ProjectMemoryPanel";
import { Alert, Flex, Segmented } from "antd";
import { WorkbenchButton } from "./antd-controls";
import { useEffect, useId, useState, type ReactNode } from "react";
import { ArrowDown, MessageSquare, Square } from "lucide-react";
import type { Project, ProjectRevision } from "../../../src/domain/project/types";
import "./project-discussion.css";
import { DiscussionUserMessage } from "./ConversationMessageCopy";
import { MessageComposer } from "./MessageComposer";
import "./execution-workspace.css";
import { MarkdownContent } from "./MarkdownContent";
import { useConversationScroll } from "./use-conversation-scroll";
import type { ConversationRun, ConversationRecovery } from "../../../src/domain/project/conversation-run";
import { ConversationRunCard } from "./ConversationRunCard";
import { conversationStatusLabels, type ConversationMessageStatus } from "./conversation-recovery";
import { mergeRecoveryTurns, RecoveredConversationReply } from "./conversation-recovery-history";

export type ProjectMessageMode = "discussion" | "understanding" | "revision";
export type ProjectMessageStatus = ConversationMessageStatus;
export type ProjectMessageComposerProps = {
  value: string;
  onChange: (value: string) => void;
  busy: boolean;
  pageFocus?: { value: string; onChange(value: string): void };
  routing?: boolean;
  placeholder?: string;
  notice?: string;
  pending: boolean;
  pendingMessage?: string;
  blocked?: boolean;
  error: string;
  status?: ProjectMessageStatus;
  failedMessage?: string;
  streamReply?: string;
  run?: ConversationRun;
  recoveryItems?: ConversationRecovery[];
  recoveryControls?: ReactNode;
  onRetryRun?: (item: ConversationRecovery) => void;
  input?: import('../../../src/domain/project/conversation-input').ConversationInput;
  onInputChange?: (input: import('../../../src/domain/project/conversation-input').ConversationInput) => void;
  controls?: ReactNode;
  onSend: () => void;
  onSteer?: () => void;
  followups?: { items: ConversationFollowup[]; paused: boolean };
  onResumeFollowups?: () => void;
  onRemoveFollowup?: (id: string) => void;
  onRetry?: () => void;
  onStop?: () => void;
};

export function ProjectMessageComposer({ value, onChange, placeholder: prompt, routing, notice, pending, blocked, error, failedMessage, status, onSend, onSteer, onStop, attachments, pageFocus, run, followups, onResumeFollowups, onRemoveFollowup, controls }: ProjectMessageComposerProps & { attachments?: ReactNode }) {
  const canSteer = pending && Boolean(onSteer);
  const disabled = blocked || routing || status === "disconnected" || !value.trim() || (pending && !canSteer);
  const placeholder = canSteer ? "补充一句，调整回复方向…" : prompt || "提个问题，或说说想怎么改…";
  return <MessageComposer label="项目消息" inputLabel="继续修改项目" value={value} onChange={onChange}
    placeholder={placeholder} maxLength={2000} attachments={<>{attachments}{pageFocus && <label>原型页面 <input aria-label="本轮原型页面" placeholder="全部页面" maxLength={160} value={pageFocus.value} onChange={event => pageFocus.onChange(event.target.value)} /></label>}</>}
    disabled={disabled} loading={routing || pending && !canSteer}
    onSubmit={canSteer ? onSteer! : onSend} submitLabel={canSteer ? "引导当前 Agent" : "发送项目消息"}
    submitTitle={canSteer ? "Enter 引导当前 Agent，立即发送" : "Enter 发送，Shift+Enter 换行"}
    feedback={<div aria-label="消息交互状态" style={{ maxHeight: "min(40dvh, 360px)", overflowY: "auto", overflowWrap: "anywhere", overscrollBehavior: "contain" }}>
      {error && !(["failed", "stopped", "disconnected"].includes(status || "") && failedMessage) && <Alert className="error-message" type="error" title={error} />}
      {pending && run?.id && workspaceAgentCapabilities(run.providerId).interactiveApproval && <WorkspaceToolApproval key={run.id} runId={run.id} />}
      {notice && <span role="status">{notice}</span>}
      {Boolean(followups?.items.length) && <section aria-label="待发送的追问">
        <span role="status">{followups!.paused ? "追问已暂停" : "追问按顺序发送"} · {followups!.items.length} 条（未送达消息仅保留在当前页面）</span>
        <ol style={{ maxHeight: 160, overflowY: "auto", overflowWrap: "anywhere", paddingInlineStart: 20 }}>
          {followups!.items.map((item, index) => <li key={item.id}>
            <span>{item.message}</span>{" · "}<small>{item.status === "sending" ? "正在确认送达" : item.status === "failed" ? "发送失败" : "等待发送"}</small>
            {item.error && <span role="alert">{item.error}</span>}
            {item.status !== "sending" && <WorkbenchButton type="button" aria-label={`移除第 ${index + 1} 条追问`} onClick={() => onRemoveFollowup?.(item.id)}>移除</WorkbenchButton>}
          </li>)}
        </ol>
        {followups!.paused && <WorkbenchButton type="button" onClick={onResumeFollowups} disabled={status === "stopping" || followups!.items[0]?.status === "sending"}>继续发送追问</WorkbenchButton>}
      </section>}
    </div>}
    toolbar={controls}
    actions={(pending || routing || followups?.items.some(item => item.status === "sending")) && onStop && <WorkbenchButton type="button" className="composer-stop-button" aria-label="停止本轮回复" title="停止本轮回复" disabled={status === "stopping"} onClick={onStop}><Square size={14} /></WorkbenchButton>}
  />;
}

export function PendingProjectReply({ composer }: { composer: ProjectMessageComposerProps }) {
  const failed = composer.status === "failed";
  const stopped = composer.status === "stopped", disconnected = composer.status === "disconnected";
  if (!composer.pending && !((failed || stopped || disconnected) && composer.failedMessage)) return null;
  const message = composer.pendingMessage || composer.failedMessage;
  const sending = composer.status === "sending";
  const label = composer.status ? conversationStatusLabels[composer.status] : "进行中";
  return <div className="pending-project-reply">
    <InterruptedMessages messages={composer.run?.interruptedMessages} />
    {message && <DiscussionUserMessage text={message} status={sending ? "发送中…" : failed ? "本轮未完成" : "已发送"} />}
    <article className="discussion-stream-reply"><strong>SpecPilot</strong>
      {composer.run && <ConversationRunCard run={composer.run} pending={composer.pending} failed={failed || disconnected} label={stopped ? "已停止" : disconnected ? "连接中断" : undefined} hasReply={Boolean(composer.streamReply)} />}
      {((composer.pending && (!composer.run || ["switching", "stopping"].includes(composer.status || ""))) || stopped || disconnected) && <p role="status">{label}</p>}
      {composer.streamReply && <MarkdownContent text={composer.streamReply} />}
      {failed && <div className="discussion-failed-message"><Alert type="error" title={<>{composer.error || "本轮回复未完成，请重试"}</>} />{composer.onRetry && <WorkbenchButton type="button" className="ghost-button" onClick={composer.onRetry}>重试这条消息</WorkbenchButton>}</div>}
      {(stopped || disconnected) && composer.onRetry && <WorkbenchButton type="button" className="ghost-button" onClick={composer.onRetry}>{stopped ? "继续这条消息" : "重新连接"}</WorkbenchButton>}
    </article>
  </div>;
}

export function ProjectDiscussion({ project, records, composer, decision, decisionChangeKey, input }: { project: Project; records: ProjectRevision[]; decision?: ReactNode; decisionChangeKey?: string; composer: ProjectMessageComposerProps; input: ReactNode }) {
  const history = useConversationScroll(`${project.id}:${records.length}:${composer.recoveryItems?.length}:${composer.pending}:${composer.streamReply?.length}:${composer.run?.agentStarted ? "1" : "0"}:${composer.run?.steps?.length || 0}:${JSON.stringify(composer.run?.tools)}:${decisionChangeKey || ""}`, `${project.id}:discussion`);
  const turns = records.filter(item => item.kind).slice().reverse();
  return <Flex component="aside" vertical className="project-discussion" aria-label="项目对话时间线">
    <header className="conversation-pane-header">
      <strong>项目沟通</strong>
      <div className="conversation-header-actions"><span>讨论与确认</span><ProjectMemoryPanel key={project.id} projectId={project.id} /></div>
    </header>
    <div className="conversation-timeline-stage">
      <div className="project-discussion-history" {...history.containerProps} aria-live="polite" aria-relevant="additions">
        {composer.recoveryControls}
        {project.sourceIdea && <DiscussionUserMessage text={project.sourceIdea} />}
        {!decision && <article><strong>项目理解</strong><MarkdownContent text={project.summary} /></article>}
        {mergeRecoveryTurns(turns, composer.recoveryItems, turn => turn.createdAt).map(entry => entry.type === "recovery" ? <RecoveredConversationReply key={entry.item.runId} item={entry.item} disabled={composer.pending || composer.status === "disconnected"} onRetry={composer.onRetryRun} /> : <div key={entry.item.id}><InterruptedMessages messages={entry.item.conversationRun?.interruptedMessages} /><DiscussionUserMessage text={entry.item.userMessage ?? entry.item.request} label={entry.item.kind === "understanding" ? "你 · 更新理解" : "你"} />{entry.item.reply && <article><strong>SpecPilot</strong>{entry.item.conversationRun && <ConversationRunCard run={{ ...entry.item.conversationRun, providerName: entry.item.conversationRun.providerName || entry.item.source?.providerName, model: entry.item.conversationRun.model || entry.item.source?.model }} />}<MarkdownContent text={entry.item.reply} /></article>}</div>)}
        <PendingProjectReply composer={composer} />
        {decision}
      </div>
      {history.showScrollLatest && <WorkbenchButton type="button" className="conversation-scroll-latest-btn" onClick={history.scrollToLatest}><ArrowDown size={13} aria-hidden />回到最新</WorkbenchButton>}
    </div>
    {input}
  </Flex>;
}

type ProjectStageLayoutProps = {
  conversation: ReactNode;
  children: ReactNode;
  execution?: boolean;
  projectName?: string;
  conversationPending?: boolean;
  previewLabel?: string;
};

export function ProjectStageLayout({ conversation, children, execution, projectName, conversationPending, previewLabel }: ProjectStageLayoutProps) {
  const [pane, setPane] = useState<"chat" | "preview">("chat");
  if (execution) return <ExecutionWorkspace conversation={conversation} projectName={projectName} conversationPending={conversationPending}>{children}</ExecutionWorkspace>;
  return <Flex component="section" className="continuous-project-workspace" data-planning-pane={previewLabel ? pane : undefined}>
    {previewLabel && <div className="planning-mobile-navigation"><Segmented aria-label="项目视图" value={pane} onChange={setPane}
      options={[{ value: "chat", label: "对话" }, { value: "preview", label: previewLabel }]} /></div>}
    {conversation}<div className="continuous-stage-content">{children}</div></Flex>;
}

function ExecutionWorkspace({ conversation, children, projectName, conversationPending }: ProjectStageLayoutProps) {
  const [chatOpen, setChatOpen] = useState(false);
  const chatId = useId();
  return <section className="continuous-project-workspace execution-workspace" data-chat-open={chatOpen}>
    <header className="execution-workspace-heading">
      <strong title={projectName}>{projectName || "项目执行"}</strong>
      <WorkbenchButton type="button" className="ghost-button execution-chat-toggle" aria-expanded={chatOpen} aria-controls={chatId} onClick={() => setChatOpen(open => !open)}>
        <MessageSquare size={16} aria-hidden="true" />
        {chatOpen ? "收起项目对话" : "打开项目对话"}
        {conversationPending && <small role="status">回复中</small>}
      </WorkbenchButton>
    </header>
    <div className="execution-workspace-discussion" id={chatId} hidden={!chatOpen}>{conversation}</div>
    <div className="continuous-stage-content execution-workspace-stage">{children}</div>
  </section>;
}

function InterruptedMessages({ messages }: { messages?: string[] }) {
  return <>{messages?.map((message, index) => <DiscussionUserMessage key={index} text={message} status="已引导至下一轮" />)}</>;
}
