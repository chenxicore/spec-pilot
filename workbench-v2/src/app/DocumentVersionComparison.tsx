import { Drawer, Empty, Flex, Typography, theme } from "antd";
import { structuredPatch } from "diff";
import { useMemo } from "react";
import { proposalMarkdown } from "../../../src/domain/project/proposal-markdown";
import type { Deliverable } from "../../../src/domain/project/types";

export type DocumentComparisonView = { previous: Deliverable; current: Deliverable };

export function DocumentVersionComparison({ view, onClose }: { view: DocumentComparisonView; onClose: () => void }) {
  const { previous, current } = view;
  const { token } = theme.useToken();
  const hunks = useMemo(() => structuredPatch("", "", proposalMarkdown(previous.lines), proposalMarkdown(current.lines),
    undefined, undefined, { context: 3, stripTrailingCr: true, timeout: 200 })?.hunks, [previous, current]);
  const renamed = previous.title !== current.title;
  return <Drawer title="版本对比" open onClose={onClose} size="min(46rem, 100vw)" destroyOnHidden>
    <Flex vertical gap={16}>
      <Typography.Text strong>v{previous.version || 1} → v{current.version || 1}</Typography.Text>
      {renamed && <Typography.Text>文档名称：{previous.title} → {current.title}</Typography.Text>}
      {!hunks ? <Typography.Text>两版差异较大，可在版本记录中分别打开全文。</Typography.Text> :
        !hunks.length && !renamed ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="两个版本的文档内容相同" /> :
        hunks.map(hunk => <section key={hunk.oldStart} aria-label={`从旧版第 ${hunk.oldStart} 行开始的差异`}>
          <Typography.Text type="secondary">原文第 {hunk.oldStart} 行 · 当前第 {hunk.newStart} 行</Typography.Text>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", marginBlock: token.marginXS, lineHeight: 1.65 }}>
            {hunk.lines.map((line, index) => {
              if (line === "\\ No newline at end of file") return <span key={index} style={{ display: "block", color: token.colorTextSecondary }}>文件末尾没有换行</span>;
              const sign = line.charAt(0);
              const background = sign === "+" ? token.colorSuccessBg : sign === "-" ? token.colorErrorBg : undefined;
              return <span key={index} style={{ display: "block", background, color: token.colorText }}>{line}</span>;
            })}
          </pre>
        </section>)}
    </Flex>
  </Drawer>;
}
