import { ConfigProvider, Table, Typography } from "antd";
import { Children, isValidElement, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import "./markdown-content.css";

function childrenOf(node: ReactNode) {
  return isValidElement<{ children?: ReactNode }>(node) ? Children.toArray(node.props.children) : [];
}

function MarkdownTable({ children }: { children?: ReactNode }) {
  const sections = Children.toArray(children);
  const header = sections.find(node => isValidElement(node) && node.type === "thead");
  const body = sections.find(node => isValidElement(node) && node.type === "tbody");
  const columns = childrenOf(childrenOf(header)[0]).map((cell, index) => ({
    title: childrenOf(cell), key: String(index),
    render: (_: unknown, row: { cells: ReactNode[][] }) => row.cells[index]
  }));
  const rows = childrenOf(body).map((row, index) => ({
    key: index,
    cells: childrenOf(row).map(childrenOf)
  }));
  return <div className="markdown-table-scroll">
    <Table bordered size="small" columns={columns} dataSource={rows} pagination={false} />
  </div>;
}

const markdownTheme = {
  components: { Typography: { fontSizeHeading1: 20, fontSizeHeading2: 18, fontSizeHeading3: 15, fontSizeHeading4: 15, lineHeight: 1.75 } },
};

/** Render model text as elements: raw HTML is ignored, links use the default safe URL transform. */
export function MarkdownContent({ text }: { text: string }) {
  return <ConfigProvider theme={markdownTheme}>
    <Typography component="div" className="markdown-content"><Markdown remarkPlugins={[remarkGfm]} skipHtml components={{
    a: ({ children, href }) => href ? <Typography.Link href={href} target="_blank" rel="noopener noreferrer">{children}</Typography.Link> : <span>{children}</span>,
    img: ({ alt }) => <span>{alt ? `[图片：${alt}]` : "[图片]"}</span>,
    table: MarkdownTable
  }}>{text}</Markdown></Typography>
  </ConfigProvider>;
}
