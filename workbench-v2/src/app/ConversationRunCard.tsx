import { Flex, Spin } from "antd";
import { WorkbenchDisclosure } from "./antd-controls";
import { useEffect, useState } from "react";
import { Activity, AlertCircle, Ban, Clock, Eye, MessageSquareText, Search, Send, Wrench } from "lucide-react";
import type { ConversationFileSource, ConversationRun, ConversationStep, ConversationTool } from "../../../src/domain/project/conversation-run";
import "./conversation-run-card.css";

export function formatConversationRunDuration(totalSeconds: number) {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  if (minutes <= 0) return `${seconds} 秒`;
  return seconds === 0 ? `${minutes} 分` : `${minutes} 分 ${seconds} 秒`;
}

type ChronologicalRunActivity =
  | { kind: "step"; timestamp: number; order: number; step: ConversationStep }
  | { kind: "file"; timestamp: number; order: number; file: ConversationFileSource }
  | { kind: "tool"; timestamp: number; order: number; tool: ConversationTool };

const TOOL_LABELS: Record<string, string> = {
  commandExecution: "执行命令",
  webSearch: "搜索资料",
  fileChange: "文件修改",
  dynamicToolCall: "调用工具"
};

function displayToolName(name: string) {
  return TOOL_LABELS[name] || name;
}

function buildChronologicalActivities(run: ConversationRun): ChronologicalRunActivity[] {
  const items: ChronologicalRunActivity[] = [];
  (run.steps || []).forEach((step, index) => {
    items.push({ kind: "step", timestamp: step.at || 0, order: index, step });
  });
  let baseOrder = run.steps?.length || 0;
  (run.files || []).forEach((file, index) => {
    items.push({ kind: "file", timestamp: file.readAt || 0, order: baseOrder + index, file });
  });
  baseOrder += run.files?.length || 0;
  (run.tools || []).forEach((tool, index) => {
    items.push({ kind: "tool", timestamp: tool.startedAt || 0, order: baseOrder + index, tool });
  });
  return items.sort((left, right) => left.timestamp - right.timestamp || left.order - right.order);
}

function renderToolIcon(name: string) {
  const lower = displayToolName(name).toLowerCase();
  if (/搜索|search|grep|glob|\brg\b/.test(lower)) return <Search size={13} aria-hidden />;
  if (/读取|阅读|read|view/.test(lower)) return <Eye size={13} aria-hidden />;
  return <Wrench size={13} aria-hidden />;
}

export function ConversationRunCard({ run, pending = false, failed = false, label, hasReply = false }: { run: ConversationRun; pending?: boolean; failed?: boolean; label?: string; hasReply?: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!pending) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pending, run.startedAt]);
  const seconds = Math.max(0, Math.floor(((run.finishedAt ?? now) - run.startedAt) / 1000));
  const durationText = formatConversationRunDuration(seconds);
  const isFailureState = failed || label === "已停止";
  const activities = buildChronologicalActivities(run);
  const hasAgentStarted = Boolean(
    hasReply
    || run.agentStarted
    || run.tools.length > 0
    || run.progress
    || run.steps?.some(step => step.kind === "progress" || /开始|处理|生成|执行|启动|完成/.test(step.text))
  );
  const hasProgressStep = Boolean(run.steps?.some(step => step.kind === "progress"));
  const engineLabel = [run.providerName, run.model].filter(Boolean).join(" · ");
  const failedCount = activities.filter(item => item.kind === "tool" ? item.tool.status === "failed" : item.kind === "file" ? item.file.status === "failed" : false).length;

  const summary = <>
    {pending ? <Spin size="small" aria-hidden /> : isFailureState ? <AlertCircle size={13} aria-hidden /> : <Clock size={13} aria-hidden />}
    <span className="conversation-run-summary-label">
      {pending
        ? <>{hasAgentStarted ? "Agent 已开始处理" : "等待 Agent 响应"} · <span aria-live="off">{durationText}</span></>
        : isFailureState ? <>{label || "未完成"} · 用时 <span aria-live="off">{durationText}</span></>
          : <>用时 · <span aria-live="off">{durationText}</span></>}
    </span>
    {failedCount > 0 && !isFailureState && <small className="conversation-run-summary-issue">{failedCount} 项未成功</small>}
  </>;

  const hasDetails = Boolean(run.progress?.trim()) || activities.some(item => item.kind !== "step" || (item.step.kind === "progress" && item.step.text.trim()));
  if (!hasDetails) {
    return <Flex className="conversation-run-caption" align="center" gap={6}>{summary}</Flex>;
  }

  return <WorkbenchDisclosure className={`conversation-run-card${isFailureState ? " is-failed" : ""}`} summary={summary}>
    <div className="conversation-run-details">
      {(engineLabel || (run.progress && !hasProgressStep)) && <div className="conversation-run-meta-row">
        {engineLabel && <span className="conversation-run-model">{engineLabel}</span>}
        {run.progress && !hasProgressStep && <span className="conversation-run-progress">{run.progress}</span>}
      </div>}
      {activities.length > 0 && <ul className="conversation-run-timeline" aria-label="执行活动记录">
        {activities.map((item, index) => {
          if (item.kind === "step") {
            const { step } = item;
            const offset = step.at >= run.startedAt ? `+${((step.at - run.startedAt) / 1000).toFixed(1)}s` : "";
            return <li key={`step-${step.kind}-${step.at}-${index}`} className={`conversation-run-activity is-step${step.kind === "progress" ? " is-progress" : ""}`}>
              {step.kind === "progress" ? <MessageSquareText size={13} aria-hidden /> : /请求已发送/.test(step.text) ? <Send size={13} aria-hidden /> : <Activity size={13} aria-hidden />}
              <span className="conversation-run-activity-name">{step.text}</span>
              {offset && <small className="conversation-run-activity-meta">{offset}</small>}
            </li>;
          }
          if (item.kind === "file") {
            const { file } = item;
            const fileFailed = file.status === "failed";
            const fileSkipped = file.status === "skipped";
            const originLabel = file.origin === "workspace" ? "项目工作区" : file.origin === "followup" ? "续问重新读取" : "用户指定";
            return <li key={`file-${file.path}-${index}`} className={`conversation-run-activity${fileFailed ? " is-failed" : fileSkipped ? " is-skipped" : ""}`}>
              {fileSkipped ? <Ban size={13} aria-hidden /> : <Eye size={13} aria-hidden />}
              <span className="conversation-run-activity-name" style={{ overflowWrap: "anywhere" }}>{fileSkipped ? `已跳过 ${file.path}` : `读取 ${file.path}`}</span>
              {fileFailed
                ? <span className="conversation-run-activity-failed">{originLabel}{file.reason ? ` · ${file.reason}` : ""} · 失败</span>
                : fileSkipped
                  ? <small className="conversation-run-activity-meta">{originLabel}{file.reason ? ` · ${file.reason}` : " · 已跳过"}</small>
                  : <small className="conversation-run-activity-meta">{originLabel}{file.truncated ? " · 已读取节选" : ""}{file.characters ? ` · ${file.characters} 字符` : ""}</small>}
            </li>;
          }
          const { tool } = item;
          const toolFailed = tool.status === "failed";
          const toolName = displayToolName(tool.name);
          const toolDuration = tool.finishedAt !== undefined && tool.finishedAt > tool.startedAt
            ? `${((tool.finishedAt - tool.startedAt) / 1000).toFixed(1)}s`
            : "";
          return <li key={`tool-${index}`} className={`conversation-run-activity${toolFailed ? " is-failed" : ""}`}>
            {renderToolIcon(toolName)}
            <span className="conversation-run-activity-name">{toolName}</span>
            {toolFailed ? <span className="conversation-run-activity-failed">失败</span>
              : tool.status === "running" ? <small className="conversation-run-activity-meta">{pending ? "进行中" : "未收到终态"}</small>
                : toolDuration ? <small className="conversation-run-activity-meta">{toolDuration}</small> : null}
          </li>;
        })}
      </ul>}
    </div>
  </WorkbenchDisclosure>;
}
