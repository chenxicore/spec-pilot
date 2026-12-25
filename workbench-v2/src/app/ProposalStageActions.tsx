import { Button, Dropdown, Flex } from "antd";
import { useState } from "react";
import type { Deliverable } from "../../../src/domain/project/types";

import { DeliveryCapabilitiesDialog } from "./DeliveryCapabilitiesDialog";
import type { DeliveryProfile } from "../../../src/domain/project/delivery-profile";

export type ProposalNextStep = (outcome: "prototype" | "delivery", capabilities: DeliveryProfile["capabilities"], prototypeVersion?: number) => void;
export type ProposalExpansionAction = {
  run: () => void;
  disabled: boolean;
  next?: ProposalNextStep;
  capabilities?: DeliveryProfile["capabilities"];
  excludesUi?: boolean;
};

export function ProposalStageActions({ artifact, expand, viewingHistory, onApprove }: {
  artifact: Deliverable;
  expand: ProposalExpansionAction;
  viewingHistory: boolean;
  onApprove: (version: number) => void;
}) {
  const version = artifact.version || 1;
  const approved = artifact.status === "approved";
  const status = artifact.status === "changes-requested" ? "待修改" : approved ? "已确认" : "待审阅";
  const [choosingDelivery, setChoosingDelivery] = useState(false);
  if (viewingHistory) return null;

  return <Flex className="proposal-stage-actions" role="group" aria-label="当前方案操作" align="center" justify="space-between" wrap gap={8}>
    <span role="status">方案 v{version} · {status}</span>
    <Flex align="center" wrap gap={6}>
      {expand.next ? <Dropdown trigger={["click"]} menu={{ items: [
        { key: "prototype", label: "生成界面原型", disabled: expand.excludesUi },
        { key: "delivery", label: "准备开发任务" },
        { key: "documents", label: "展开技术与开发计划" }
      ], onClick: ({ key }) => {
        if (key === "documents") expand.run();
        else if (key === "prototype") expand.next?.("prototype", Array.from(new Set([...(expand.capabilities || []), "ui"])));
        else setChoosingDelivery(true);
      } }}><Button size="small" type={approved ? "primary" : "default"} disabled={expand.disabled}>继续推进</Button></Dropdown>
        : <Button size="small" type={approved ? "primary" : "default"} disabled={expand.disabled} onClick={expand.run}>展开技术与开发计划</Button>}
      {!approved && <Button size="small" type="primary" disabled={expand.disabled} onClick={() => onApprove(version)}>确认方案 v{version}</Button>}
    </Flex>
    {choosingDelivery && <DeliveryCapabilitiesDialog initial={expand.capabilities || []} uiMode={expand.excludesUi ? "excluded" : "optional"}
      busy={expand.disabled} onCancel={() => setChoosingDelivery(false)}
      onConfirm={selected => { setChoosingDelivery(false); expand.next?.("delivery", selected); }} />}
  </Flex>;
}
