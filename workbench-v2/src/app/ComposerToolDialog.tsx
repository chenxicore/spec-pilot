import { WorkbenchButton } from "./antd-controls";
import { Modal, Flex } from "antd";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";

/** Tool forms live outside the message form: Enter in a search never sends chat. */
export function ComposerToolDialog({ title, open, onClose, children }: { title: string; open: boolean; onClose: () => void; children: ReactNode }) {
  const trigger = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    trigger.current = previous?.closest("form")?.querySelector(".composer-add-button") || previous;
  }, [open]);
  return <Modal open={open} title={<Flex component="header" className="composer-tool-dialog-heading">
      <strong>{title}</strong><WorkbenchButton type="button" aria-label={`关闭${title}`} onClick={onClose}><X size={18} /></WorkbenchButton>
    </Flex>}
    centered width={640} footer={null} closable={false} destroyOnHidden onCancel={onClose} mask={{ closable: true }}
    classNames={{ container: "composer-tool-dialog" }}
    styles={{ container: { padding: 0 }, header: { margin: 0 }, mask: { background: "#00000026" } }}
    afterClose={() => trigger.current?.focus()}>
    <div className="composer-tool-dialog-content" onSubmit={event => { event.preventDefault(); event.stopPropagation(); }}>{children}</div>
  </Modal>;
}

export function ComposerToolAction({ title, icon, children }: { title: string; icon?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <><WorkbenchButton type="button" data-composer-action onClick={() => setOpen(true)}>{icon}{title}</WorkbenchButton><ComposerToolDialog title={title} open={open} onClose={() => setOpen(false)}>{children}</ComposerToolDialog></>;
}
