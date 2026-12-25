import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function renderProposalHtml(markdown: string): string {
  return renderToStaticMarkup(
    <Markdown remarkPlugins={[remarkGfm]} skipHtml components={{
      img: ({ alt }) => <span>{alt}</span>,
      a: ({ href, children }) => href && /^(?:https?:\/\/|#)/i.test(href)
        ? <a href={href} rel="noreferrer">{children}</a>
        : <span>{children}</span>
    }}>{markdown}</Markdown>
  );
}
