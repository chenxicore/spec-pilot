import { WorkbenchButton } from "./antd-controls";
import { PanelLeft, PanelLeftClose } from "lucide-react";

export function NavigationToggle({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const label = collapsed ? "展开主导航" : "收起主导航";
  return <WorkbenchButton className="project-navigation-toggle" type="button" aria-label={label} title={label} aria-controls="main-navigation" aria-expanded={!collapsed} onClick={onToggle}>
    {collapsed ? <PanelLeft size={18} /> : <PanelLeftClose size={18} />}
  </WorkbenchButton>;
}
