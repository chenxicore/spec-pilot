import { Button, Card, Flex, Radio, Typography } from "antd";
import { useId, type ReactNode } from "react";
import { deliveryCapabilities, deliveryCapabilityLabels, profileExcludesUi, projectOutcomeLabels, projectOutcomes, type DeliveryProfile, type ProjectOutcome } from "../../../src/domain/project/delivery-profile";
import type { Project } from "../../../src/domain/project/types";
import { WorkbenchCheckbox, WorkbenchTextArea } from "./antd-controls";

type ProfileEditorProps = {
  profile: DeliveryProfile;
  outcome: ProjectOutcome;
  disabled: boolean;
  onChange: (next: DeliveryProfile) => void;
};

function TechnicalScope({ profile, outcome, disabled, onChange }: ProfileEditorProps) {
  const selected = profile.capabilities;
  return <Flex vertical gap={8}>
    <Typography.Text strong>{outcome === "plan" ? "技术形态（选填）" : "技术形态"}</Typography.Text>
    {outcome === "plan" && !selected.length && <Typography.Text type="secondary">技术形态待定，不影响生成方案。</Typography.Text>}
    <Flex role="group" aria-label="技术形态" gap={8} wrap>{deliveryCapabilities.map(capability =>
      <WorkbenchCheckbox key={capability} checked={selected.includes(capability)} disabled={disabled || (outcome === "prototype" && capability === "ui")}
        onChange={({ target }) => onChange({ ...profile, capabilities: target.checked ? [...selected, capability] : selected.filter(id => id !== capability) })}>
        {deliveryCapabilityLabels[capability]}
      </WorkbenchCheckbox>)}</Flex>
    {outcome === "plan" && !!selected.length && <div><Button type="link" size="small" disabled={disabled}
      onClick={() => onChange({ ...profile, capabilities: [] })}>暂不决定技术形态</Button></div>}
    <label>明确不做的内容（选填）
      <WorkbenchTextArea aria-label="明确不做的内容" rows={2} disabled={disabled} value={profile.outOfScope.join("\n")}
        onChange={event => onChange({ ...profile, outOfScope: event.target.value.split("\n") })} />
    </label>
  </Flex>;
}

export function UnderstandingConfirmation({ project, question, profile, outcome, disabled, busy, onChange, onConfirm, feedback }: ProfileEditorProps & {
  project: Project; question?: string; busy: boolean; onConfirm: () => void; feedback?: ReactNode;
}) {
  const hasUi = profile.capabilities.includes("ui");
  const excludesUi = profileExcludesUi(profile.outOfScope);
  const scopeConflict = outcome !== "plan" && hasUi && excludesUi;
  const questionId = useId();
  const scopeHintId = useId();
  const needsShape = outcome !== "plan" && !profile.capabilities.length;
  const confirmLabel = outcome === "plan" ? "确认理解，生成方案" : hasUi ? "进入原型生成准备" : "生成方案与开发任务包";
  const description = outcome === "plan"
    ? profile.planningDepth === "detailed" ? "按已选的详细范围生成需求说明、技术方案和开发计划，不开始实施。" : "先生成一份主方案，看完再决定是否展开详细设计。"
    : outcome === "prototype" ? "验证界面和交互，不验证后台业务是否跑通。"
    : hasUi ? "先准备界面原型和开发任务，实际写代码前还要单独确认。" : "先生成方案和开发任务，实际写代码前还要单独确认。";
  return <Card size="small" role="region" aria-label="当前理解待确认" title="第 2 步 · 确认项目理解">
    <Flex vertical gap={12}>
      <Typography.Paragraph ellipsis={{ rows: 3, expandable: true, symbol: "展开" }} style={{ margin: 0 }}>{project.summary}</Typography.Paragraph>
      {question && <Flex vertical gap={4}>
        <Typography.Text id={questionId}><strong>想确认：</strong>{question}</Typography.Text>
        <WorkbenchTextArea aria-label="回答待确认问题" aria-describedby={questionId} autoSize={{ minRows: 1, maxRows: 4 }}
          placeholder="选填，留空则保持待确认" maxLength={2000} disabled={disabled}
          value={profile.clarification?.question === question ? profile.clarification.answer : ""}
          onChange={event => onChange({ ...profile, clarification: { question, answer: event.target.value } })} />
      </Flex>}
      <Flex vertical gap={8}>
        <Typography.Text strong>本次目标</Typography.Text>
        <Radio.Group aria-label="本次目标产出" aria-describedby={excludesUi ? scopeHintId : undefined} role="radiogroup" value={outcome} disabled={disabled}
          options={projectOutcomes.map(value => ({ value, label: projectOutcomeLabels[value], disabled: value === "prototype" && excludesUi }))}
          onChange={({ target }) => {
            const goal: ProjectOutcome = target.value;
            onChange({ ...profile, outcome: goal,
              capabilities: goal === "prototype" && !hasUi ? [...profile.capabilities, "ui"] : profile.capabilities,
              ...(goal === "plan" ? { planningDepth: "proposal" } : {}) });
          }} />
        {excludesUi && <Typography.Text type="secondary" id={scopeHintId}>当前范围已排除用户界面。如需界面原型，请先修改下方「明确不做的内容」。</Typography.Text>}
        <Typography.Text type="secondary">{description}</Typography.Text>
      </Flex>
      <TechnicalScope profile={profile} outcome={outcome} disabled={disabled} onChange={onChange} />
      {feedback}
      {needsShape && <Typography.Text type="secondary" role="status">准备开发前，请至少选择一种技术形态。</Typography.Text>}
      <Button type="primary" loading={busy} disabled={disabled || needsShape || scopeConflict} onClick={onConfirm}>{confirmLabel}</Button>
    </Flex>
  </Card>;
}
