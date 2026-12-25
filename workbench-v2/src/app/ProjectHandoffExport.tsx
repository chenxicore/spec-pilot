import { WorkbenchButton } from "./antd-controls";
import { Download, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Modal } from "antd";
import "./project-handoff-export.css";

const EXPORT_FORMATS = [
  { id: "markdown", label: "Markdown", use: "继续编辑", description: "便于在文档或代码仓库里维护。" },
  { id: "html", label: "HTML", use: "离线阅读", description: "用浏览器打开交接文档，不是可运行原型。" },
  { id: "json", label: "JSON", use: "程序读取", description: "供工具读取结构化数据，不是项目备份。" },
] as const;

export function ProjectHandoffExport({ projectId }: { projectId: string }) {
  const dialogId = useId();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const firstFormatRef = useRef<HTMLAnchorElement>(null);
  const closeExport = () => setOpen(false);

  return <>
    <WorkbenchButton ref={triggerRef} type="button" className="workspace-export-trigger"
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <Download size={14} aria-hidden="true" /> 导出项目
    </WorkbenchButton>
    <Modal open={open} title={<header className="project-handoff-heading">
        <h2>导出交付包</h2>
        <WorkbenchButton type="button" className="project-handoff-close" aria-label="关闭导出交付包" onClick={closeExport}>
          <X size={16} aria-hidden="true" />
        </WorkbenchButton>
      </header>}
      centered width={388} closable={false} footer={null} destroyOnHidden mask={{ closable: true }} onCancel={closeExport}
      classNames={{ container: "project-handoff-dialog" }}
      styles={{ container: { padding: 16 }, header: { margin: 0 }, mask: { background: "rgb(49 42 37 / 32%)" } }}
      afterOpenChange={isOpen => { if (isOpen) firstFormatRef.current?.focus(); }}
      afterClose={() => triggerRef.current?.focus()}>
      <ul className="project-handoff-formats">
            {EXPORT_FORMATS.map((format, index) => {
              const formatId = `${dialogId}-${format.id}`;
              return <li key={format.id}>
                <a ref={index === 0 ? firstFormatRef : undefined}
                  href={`/api/projects/${encodeURIComponent(projectId)}/export?format=${format.id}`} download
                  aria-labelledby={`${formatId}-use ${formatId}-name`} aria-describedby={`${formatId}-description`}
                  onClick={closeExport}>
                  <strong id={`${formatId}-use`}>{format.use}</strong>
                  <span id={`${formatId}-name`} className="project-handoff-format">{format.label}</span>
                  <span id={`${formatId}-description`} className="project-handoff-description">{format.description}</span>
                </a>
              </li>;
            })}
      </ul>
    </Modal>
  </>;
}
