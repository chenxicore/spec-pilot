import { ApiError } from "./api";

export type ConversationMessageStatus = "idle" | "sending" | "starting" | "switching" | "replying" | "stopping" | "stopped" | "disconnected" | "failed" | "completed";
export const conversationStatusLabels: Record<ConversationMessageStatus, string> = {
  idle: "", sending: "发送中…", starting: "等待 Agent 启动…", switching: "正在停止上一轮，随后发送引导消息…",
  replying: "Agent 正在回复…", stopping: "正在停止本轮…", stopped: "本轮已停止", disconnected: "连接已中断，运行可能仍在继续，请先重新连接", failed: "本轮未完成", completed: "已完成"
};
export function conversationFailureStatus(error: unknown): ConversationMessageStatus {
  if (error instanceof ApiError && error.code === "AGENT_CANCELLED") return "stopped";
  if (error instanceof TypeError || error instanceof ApiError && ["DISCUSSION_STREAM_INCOMPLETE", "DISCUSSION_STREAM_INVALID", "AGENT_OWNER_CHANGED"].includes(error.code || "")) return "disconnected";
  return "failed";
}
