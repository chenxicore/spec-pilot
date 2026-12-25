import type { Deliverable } from "./types";

export type MessageIntent =
  | { action: "discussion" }
  | { action: "clarify"; question: string }
  | { action: "understanding"; instruction: string }
  | { action: "revision"; deliverableId: Deliverable["id"]; instruction: string };

// Fast path only for read-only turns. An open document alone never authorizes an edit.
export function explicitlyDiscusses(message: string) {
  const text = message.trim();
  if (/^(我觉得|我感觉|我担心|在我看来)/.test(text) && !/[，,。；;！!\n]|请|帮我|更新|写入|改成/.test(text)) return true;
  return /先不改|先别改|先聊聊|先讨论|先说说|只讨论|只回复|只解释|只分析|是什么意思[？?。 ]*$|[吗么呢？?][？?。 ]*$/.test(text);
}
