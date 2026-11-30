import ReactMarkdown from "react-markdown";
import { safeMarkdownLink, sanitizePostmortemMarkdown } from "./markdown";

export function Postmortem({ markdown, sanitized = false }: { markdown: string; sanitized?: boolean }) {
  return <div className="markdown"><ReactMarkdown skipHtml urlTransform={safeMarkdownLink} disallowedElements={["img"]}>
    {sanitized ? markdown : sanitizePostmortemMarkdown(markdown)}
  </ReactMarkdown></div>;
}
