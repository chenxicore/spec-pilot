import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ConfigProvider, type ThemeConfig } from "antd";
import { StyleProvider } from "@ant-design/cssinjs";
import zhCN from "antd/locale/zh_CN";
import { App } from "./app/App";
import "./app/workbench.css";
import "./app/intake-layout.css";

// Ant Design derives palettes from concrete colors. Resolve the same CSS tokens
// used by the workbench so portals and page controls share their states.
const palette = getComputedStyle(document.documentElement);
const color = (role: string) => palette.getPropertyValue(`--sp-${role}`).trim();

const theme: ThemeConfig = {
  token: {
    colorPrimary: color("primary"),
    colorPrimaryHover: color("primary-hover"),
    colorPrimaryActive: color("primary-active"),
    colorPrimaryBg: color("primary-bg"),
    colorPrimaryBgHover: color("border"),
    colorPrimaryBorder: color("primary-border"),
    colorPrimaryBorderHover: color("text-tertiary"),
    colorPrimaryText: color("primary"),
    colorPrimaryTextHover: color("primary-hover"),
    colorPrimaryTextActive: color("primary-active"),
    colorLink: color("primary"),
    colorLinkHover: color("primary-hover"),
    colorLinkActive: color("primary-active"),
    colorText: color("text-primary"),
    colorTextSecondary: color("text-secondary"),
    colorTextTertiary: color("text-tertiary"),
    colorBgLayout: color("canvas"),
    colorBgContainer: color("surface"),
    colorBorder: color("border-strong"),
    colorBorderSecondary: color("border"),
    colorSuccess: color("success"),
    colorSuccessBg: color("success-bg"),
    colorSuccessBorder: color("success-border"),
    colorWarning: color("warning"),
    colorWarningBg: color("warning-bg"),
    colorWarningBorder: color("warning-border"),
    colorError: color("danger"),
    colorErrorBg: color("danger-bg"),
    colorErrorBorder: color("danger-border"),
    colorInfo: color("info"),
    colorInfoBg: color("info-bg"),
    colorInfoBorder: color("info-border"),
    borderRadius: 10,
    fontSize: 14
  },
  components: {
    Layout: { bodyBg: color("canvas"), siderBg: color("surface"), lightSiderBg: color("surface") },
    Menu: { itemHeight: 36, activeBarBorderWidth: 0 },
    Steps: { iconSizeSM: 24 },
    Card: { borderRadiusLG: 14 },
    Popover: { titleMinWidth: 0 },
  }
};

ConfigProvider.config({ theme });

const earlier = /^#\/project\/(overview|results|tasks)\?/.exec(location.hash);
if (earlier) {
  const params = new URLSearchParams(location.hash.split("?")[1]);
  const project = params.get("id");
  if (project) {
    const target = earlier[1] === "tasks"
      ? new URLSearchParams({ project, tab: "tasks", ...(params.get("item") && { task: params.get("item")! }) })
      : new URLSearchParams({ project, stage: "delivery", tab: earlier[1] === "results" ? "prd" : "overview" });
    history.replaceState(history.state, "", `#/${earlier[1] === "tasks" ? "agent" : "project"}?${target}`);
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <StyleProvider layer>
      <ConfigProvider locale={zhCN} theme={theme} button={{ autoInsertSpace: false }} wave={{ disabled: true }}>
        <App />
      </ConfigProvider>
    </StyleProvider>
  </StrictMode>
);
