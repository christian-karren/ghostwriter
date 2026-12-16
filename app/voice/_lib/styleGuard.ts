import type { WritingFormat } from "./types";

function scrubMarkdown(text: string): string {
  const destinations: string[] = [];
  let marker = "\uFDD0";
  while (text.includes(marker)) marker += "x";
  const prose = text.replace(/\[([^[\]\n]+)\]\((<(?:\\[^\r\n]|[^<>\\\r\n])+>|(?:\\[^\r\n]|[^\s()\\]|\((?:\\[^\r\n]|[^()\\\r\n])*\))+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)/g, (_, label: string, destination: string) => {
    // Markdown escapes only ASCII punctuation; percent-encoded URLs stay intact.
    const url = (destination.startsWith("<") ? destination.slice(1, -1) : destination)
      .replace(/\\([\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e])/g, "$1");
    return `${label} (${marker}${destinations.push(url) - 1}${marker})`;
  });
  return (
    prose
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
      .replace(new RegExp(`${marker}(\\d+)${marker}`, "g"), (_, index: string) => destinations[Number(index)])
  );
}

export function scrubForFormat(text: string, format: WritingFormat): string {
  return format === "blog" ? text : scrubMarkdown(text);
}
