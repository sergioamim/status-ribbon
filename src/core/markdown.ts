import type { Parent } from "mdast";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";

const markdown = unified().use(remarkParse).use(remarkStringify);
const externalSchemes = new Set(["https:", "http:", "mailto:"]);

export function safeMarkdownLink(value: string): string {
  if (!value || /[\u0000-\u0020\u007f\\]/u.test(value) || value.startsWith("//")) return "";
  try {
    const base = "https://status.invalid/";
    return externalSchemes.has(new URL(value, base).protocol) ? value : "";
  } catch {
    return "";
  }
}

function removeUnsafeMarkup(parent: Parent) {
  let blockedElement: "script" | "style" | null = null;
  parent.children = parent.children.flatMap((node): typeof parent.children => {
    if (node.type === "html") {
      const open = /^<(script|style)(?:\s|>|\/)/iu.exec(node.value)?.[1]?.toLowerCase();
      if (open === "script" || open === "style") blockedElement = open;
      if (blockedElement && node.value.toLowerCase().includes(`</${blockedElement}`)) blockedElement = null;
      return [];
    }
    if (blockedElement) return [];
    if (node.type === "image" || node.type === "imageReference") return node.alt ? [{ type: "text", value: node.alt }] : [];
    if (node.type === "definition" && !safeMarkdownLink(node.url)) return [];
    if ("children" in node) removeUnsafeMarkup(node);
    if (node.type === "link" && !safeMarkdownLink(node.url)) return node.children;
    return [node];
  });
}

export function sanitizePostmortemMarkdown(value: string): string {
  const tree = markdown.parse(value);
  removeUnsafeMarkup(tree);
  return markdown.stringify(tree).trim();
}
