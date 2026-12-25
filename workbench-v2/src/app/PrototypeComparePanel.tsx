import { Card, Col, ConfigProvider, Flex, Row, Segmented, Typography } from "antd";
import { WorkbenchViewport, WorkbenchEmpty } from "./antd-controls";
import type { AgentTask, Deliverable } from "../../../src/domain/project/types";
import { agentTaskPrototypeFileUrl, prototypeArtifactFileUrl } from "./api";

export type PrototypeCompareMode = "prototype" | "split" | "product";
export type PrototypeCompareViewport = "desktop" | "tablet" | "mobile";

type Props = {
  projectId: string;
  task?: AgentTask;
  currentPrototype: Deliverable | null;
  productUrl: string;
  productLabel: string;
  mode: PrototypeCompareMode;
  viewport: PrototypeCompareViewport;
  onModeChange: (mode: PrototypeCompareMode) => void;
  onViewportChange: (viewport: PrototypeCompareViewport) => void;
};

export function PrototypeComparePanel({ projectId, task, currentPrototype, productUrl, productLabel, mode, viewport, onModeChange, onViewportChange }: Props) {
  const frozenArtifact = task?.prototypeArtifact;
  const artifact = frozenArtifact || currentPrototype?.artifact;
  const prototypeUrl = artifact ? frozenArtifact ? agentTaskPrototypeFileUrl(projectId, task!.id, artifact.entryPath) : prototypeArtifactFileUrl(projectId, artifact.entryPath, "runtime") : "";
  const prototypeVersion = task?.sourcePrototypeVersion || currentPrototype?.version || 1;
  const showPrototype = mode !== "product";
  const showProduct = mode !== "prototype";
  const frames = [
    ...(showPrototype ? [{
      title: "实施原型", frameTitle: "实施原型", url: prototypeUrl,
      caption: `v${prototypeVersion} · ${artifact?.generatedAt ? new Date(artifact.generatedAt).toLocaleString("zh-CN") : "未记录生成时间"}`,
      empty: "当前项目没有可运行的原型文件。",
      sandbox: "allow-scripts allow-forms allow-modals allow-popups allow-downloads",
    }] : []),
    ...(showProduct ? [{
      title: "当前成品", frameTitle: "当前运行项目", url: productUrl,
      caption: productLabel, empty: "当前工作区还没有可预览成品，请先完成构建或启动项目。",
      sandbox: undefined,
    }] : []),
  ];

  return <div className={`prototype-compare-panel compare-${mode} viewport-${viewport}`}>
    <Card size="small">
      <Flex align="center" justify="space-between" wrap gap={12}>
        <Flex vertical gap={4}>
          <Typography.Text type="secondary">验收基准</Typography.Text>
          <Typography.Text strong>{artifact ? `实施原型 v${prototypeVersion}` : "尚未生成可运行原型"}</Typography.Text>
          <Typography.Text type="secondary">{frozenArtifact ? "来自实施任务冻结版本" : artifact ? "来自当前项目原型" : "先生成真实 HTML 原型后再进行查看"}</Typography.Text>
        </Flex>
        <Flex vertical align="start" gap={8}>
          <Segmented<PrototypeCompareMode> size="small" className="workbench-segmented" aria-label="原型对照视图"
            value={mode} onChange={onModeChange}
            options={[{ value: "prototype", label: "仅看原型" }, { value: "split", label: "左右对照" }, { value: "product", label: "仅看成品" }]} />
          <WorkbenchViewport label="原型对照设备" value={viewport} onChange={onViewportChange} devices={["desktop", "tablet", "mobile"]} />
        </Flex>
      </Flex>
    </Card>
    <ConfigProvider theme={{ token: { screenSMMax: 850, screenMDMin: 851, screenMD: 851 } }}>
      <Row className="prototype-compare-stage" justify="center" gutter={[12, 12]} style={{ marginTop: 12 }}>
        {frames.map(frame => <Col key={frame.title} xs={24} md={mode === "split" ? 12 : 24}
          style={{ maxWidth: mode === "split" ? undefined : 772, minWidth: 0 }}>
          <Card size="small" className="prototype-compare-frame"
            title={<Flex vertical>
              <Typography.Text strong>{frame.title}</Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12, whiteSpace: "normal" }}>{frame.caption}</Typography.Text>
            </Flex>}
            extra={frame.url && <Typography.Link href={frame.url} target="_blank" rel="noreferrer">新窗口打开</Typography.Link>}>
            {frame.url ? <Flex justify="center" className="prototype-compare-viewport">
              <iframe key={frame.url} title={frame.frameTitle} src={frame.url} sandbox={frame.sandbox} />
            </Flex> : <WorkbenchEmpty className="execution-empty" description={frame.empty} />}
          </Card>
        </Col>)}
      </Row>
    </ConfigProvider>
  </div>;
}
