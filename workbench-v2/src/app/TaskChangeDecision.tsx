import { Button, Collapse, Flex, Select, Typography } from "antd";
import type { AgentTask, FileChange } from "../../../src/domain/project/types";

export function taskCheckConclusion(task: Pick<AgentTask, "status" | "verificationStatus" | "stale" | "validations" | "securityReview">): string | undefined {
  if (task.stale) return "任务内容已更新，旧结果不代表当前成果。";
  if (task.securityReview && task.securityReview.status !== "passed") return task.securityReview.summary;
  const current = task.validations?.filter(item => !item.stale) ?? [];
  if (current.some(item => item.status === "failed") || task.verificationStatus === "failed") return "未通过检查。";
  if (task.validations?.length && !current.length) return "已有检查结果过期，尚待重新检查。";
  if (task.verificationStatus === "gaps" || current.some(item => item.status === "skipped")) return "仍有检查未完成。";
  if (task.verificationStatus === "passed") return "已验证完成。";
  if (current.length) return "已记录的检查通过，整体结果尚未确认。";
  if (task.status === "done" || task.verificationStatus === "pending") return "尚无已确认的检查结论。";
}

export function TaskChangeDecision({ changes, selected, busy, onSelect, onDecide, onShowDiff, diffOpen, diff, diffError }: {
  changes: FileChange[]; selected: FileChange; busy: boolean;
  onSelect: (path: string) => void; onDecide: (decision: "accepted" | "rejected") => void;
  onShowDiff: (open: boolean) => void; diffOpen: boolean; diff?: string; diffError: boolean;
}) {
  const pending = changes.filter(item => !item.review || item.review === "pending").length;
  const action = selected.type === "deleted" ? "删除" : selected.type === "added" ? "新增" : "修改";
  return <Flex vertical gap={8} role="region" aria-label="确认本次修改">
    <Typography.Text strong>确认本次修改 · {pending} 项待决定</Typography.Text>
    <Select aria-label="选择要确认的文件" value={selected.path} onChange={onSelect}
      options={changes.map(item => ({ value: item.path, label: item.path }))} />
    <Typography.Text>本次{action}了 {selected.path}。{selected.review === "accepted" ? "已保留这项修改。" : selected.review === "rejected" ? "已撤回这项修改。" : "保留会采用这项修改；撤回只恢复这个文件。"}</Typography.Text>
    {(!selected.review || selected.review === "pending") && <Flex gap={8} wrap>
      <Button type="primary" disabled={busy} onClick={() => onDecide("accepted")}>保留这项修改</Button>
      <Button disabled={busy} onClick={() => onDecide("rejected")}>撤回这项修改</Button>
    </Flex>}
    <Collapse ghost size="small" activeKey={diffOpen ? ["diff"] : []} onChange={keys => onShowDiff(keys.includes("diff"))}
      items={[{ key: "diff", label: "核对代码差异", children: <Typography><pre aria-label="文件 Diff">{diff || (diffError ? "差异读取失败，请收起后重试。" : selected.binary ? "该文件为二进制文件。" : diff === "" ? "没有文本差异。" : "正在读取差异…")}</pre></Typography> }]} />
  </Flex>;
}
