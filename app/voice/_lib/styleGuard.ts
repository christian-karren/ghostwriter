import type { WritingFormat } from "./types";

function scrubMarkdown(text: string): string {
  return (
    text
      // bold: **text** or __text__
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/__(.+?)__/g, "$1")
      // italic: *text* (but not part of bold) and _text_
      .replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\w)/g, "$1$2")
      .replace(/(^|[^_\w])_(?!\s)([^_\n]+?)(?<!\s)_(?!\w)/g, "$1$2")
      // headings: leading "#" on a line
      .replace(/^\s*#{1,6}\s+/gm, "")
      // blockquote markers: leading ">"
      .replace(/^\s*>\s?/gm, "")
      // inline links: [text](url) -> text
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
  );
}

export function scrubForFormat(text: string, format: WritingFormat): string {
  return format === "blog" ? text : scrubMarkdown(text);
}
