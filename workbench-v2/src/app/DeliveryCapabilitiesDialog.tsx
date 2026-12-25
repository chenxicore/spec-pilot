import { Checkbox, Modal } from "antd";
import { useState } from "react";
import { deliveryCapabilities, deliveryCapabilityLabels, type DeliveryProfile } from "../../../src/domain/project/delivery-profile";

type Capabilities = DeliveryProfile["capabilities"];
export function DeliveryCapabilitiesDialog({ initial, uiMode, busy, onCancel, onConfirm }: {
  initial: Capabilities;
  uiMode: "required" | "optional" | "excluded";
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (selected: Capabilities) => void;
}) {
  const [selected, setSelected] = useState<Capabilities>(() => deliveryCapabilities.filter(capability =>
    capability === "ui" && uiMode !== "optional" ? uiMode === "required" : initial.includes(capability)));
  return <Modal open title="这次准备开发什么？" okText="生成开发任务包" cancelText="取消"
    okButtonProps={{ disabled: busy || !selected.length }} onCancel={onCancel} onOk={() => onConfirm(selected)}>
    <Checkbox.Group value={selected} onChange={values => setSelected(values)}
      options={deliveryCapabilities.map(value => ({ value, label: deliveryCapabilityLabels[value], disabled: value === "ui" && uiMode !== "optional" }))} />
  </Modal>;
}
