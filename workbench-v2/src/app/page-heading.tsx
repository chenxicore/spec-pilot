import { Typography, Flex } from "antd";
import type { ReactNode } from "react";

export function PageHeading({ title, meta, actions, className = "" }: { title: string; meta?: ReactNode; actions?: ReactNode; className?: string }) {
  return <header className={`page-heading ${className}`}>
    <div className="page-heading-title">
      <Typography.Title level={1}>{title}</Typography.Title>
      {meta != null && <span className="page-heading-meta" aria-live="polite">{meta}</span>}
    </div>
    {actions && <Flex className="page-heading-actions">{actions}</Flex>}
  </header>;
}
