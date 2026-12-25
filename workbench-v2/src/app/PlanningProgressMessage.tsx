import { Button, Flex, Spin, Typography } from "antd";
import { useEffect, useState } from "react";
import type { PlanningRun, PlanningStage } from "../../../src/domain/project/planning-progress";
import { WorkbenchDisclosure } from "./antd-controls";
import { formatConversationRunDuration } from "./ConversationRunCard";

const stageLabels: Record<PlanningStage, string> = {
  preparing: "正在准备方案",
  reading: "正在读取参考资料",
  deciding: "正在梳理核心决策",
  writing: "正在撰写方案",
  checking: "正在检查方案",
  revising: "正在修订方案"
};

export function PlanningProgressMessage({ run, onRetry, directDraft = false }: { run: PlanningRun; onRetry: () => void; directDraft?: boolean }) {
  const [now, setNow] = useState(Date.now);
  const running = run.status === "running";
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running, run.id]);

  const stage = running ? stageLabels[run.stage] : run.status === "failed" ? "方案生成失败" : "方案已生成";
  // Older bridges used the same vague error for protocol and quality failures.
  const error = directDraft && run.error === "方案未通过完整性或质量检查，可重新生成。"
    ? "本次未保存方案，项目需求已保留。" : run.error;
  const elapsed = formatConversationRunDuration(((run.finishedAt ?? now) - run.startedAt) / 1000);
  const visibleDetails = run.details.filter(detail => detail !== "Agent 已开始处理方案请求");
  return <article className="discussion-stream-reply" aria-label="方案生成进度">
    <strong>SpecPilot</strong>
    <Flex className="conversation-run-caption" align="center" wrap gap={6}>
      {running && <Spin size="small" aria-hidden />}
      <span role="status">{stage}</span>
      <span aria-live="off">· 已用 {elapsed}</span>
    </Flex>
    {running && now - run.startedAt >= 30_000 && <Typography.Paragraph type="secondary">可以先离开本页，返回这个项目可继续查看生成进度。</Typography.Paragraph>}
    {running && run.preview && <Typography.Paragraph>
      <Typography.Text strong>初步方案</Typography.Text>　{run.preview}
    </Typography.Paragraph>}
    {run.status === "failed" && <Flex vertical align="start" gap={6}>
      <Typography.Text type="danger" role="alert">{error || "本次生成未完成，请重试。"}</Typography.Text>
      <Button size="small" onClick={onRetry}>重试生成</Button>
    </Flex>}
    {visibleDetails.length > 0 && <WorkbenchDisclosure key={run.id} className="conversation-run-card" summary="查看生成细节">
      <ul className="conversation-run-details" aria-label="生成细节">
        {visibleDetails.map((detail, index) => <li key={index}>{detail}</li>)}
      </ul>
    </WorkbenchDisclosure>}
  </article>;
}
