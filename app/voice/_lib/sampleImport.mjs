import { isReplyAttribution, stripSentBody } from "./sentMail.mjs";

const ARTICLE_BLOCK = "p, h2, h3, li, blockquote";
const IGNORED_ARTICLE_NODE = "script, style, noscript, template";

/** @param {Node} node */
function articleBlockText(node) {
  if (node.nodeType === 8) return "";
  if (node.nodeType !== 1) return node.textContent ?? "";
  const element = /** @type {Element} */ (node);
  if (element.matches(IGNORED_ARTICLE_NODE)) return "";
  const text = Array.from(element.childNodes, articleBlockText).join("");
  return element.matches(ARTICLE_BLOCK) ? `\n\n${text.trim()}\n\n` : text;
}

/** @param {Element} article */
export function articleContent(article) {
  const blocks = [...article.querySelectorAll(ARTICLE_BLOCK)];
  return blocks.filter((node) => {
    const container = node.parentElement?.closest("li, blockquote");
    return !container || !article.contains(container);
  }).map((node) => articleBlockText(node).replace(/\n(?:[ \t]*\n){2,}/g, "\n\n").trim())
    .filter(Boolean).join("\n\n");
}

/** @param {string} name */
export function authorSlug(name) {
  return name.trim().normalize("NFKC").toLowerCase()
    .replace(/\p{Script=Latin}+/gu, (word) => word.normalize("NFKD").replace(/\p{M}/gu, ""))
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
}

/** @param {string} text */
export function detectFormat(text) {
  const trimmed = text.trim();
  let fence = "";
  let hasFence = false;
  const prose = trimmed.split(/\r?\n/).map((line) => {
    if (fence) {
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (closing?.startsWith(fence)) fence = "";
      return "";
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (!opening) return line;
    fence = opening;
    hasFence = true;
    return "";
  }).join("\n").trimStart();
  if (/^#{1,6}\s/m.test(prose)) return "blog";
  if (/^(?:(?:re|fwd):[^\n]*\n\s*)?(?:hi|hey|hello|dear)\b[^\n]*[,!:][ \t]*\n/i.test(prose) ||
    /^(?:From|To|Subject):\s|^(?:Sent from my\b|Get Outlook for\b)/im.test(prose) ||
    prose.split("\n").some(isReplyAttribution)) return "email";
  if (hasFence) return "blog";
  if (!/\n\s*\n|^\s*>/m.test(trimmed) && Array.from(trimmed).length <= 280) return "tweet";
  return "blog";
}

/** @param {string} text @param {string} format */
export function sampleImportContent(text, format) {
  const content = text.trim();
  if (format !== "email") return content;
  const normalized = content.replace(/\r\n?/g, "\n");
  const separator = normalized.indexOf("\n\n");
  const headers = separator < 0 ? "" : normalized.slice(0, separator);
  const outlookExport = /^From:/i.test(headers) &&
    /^(?:Sent|Date):/im.test(headers) && /^To:/im.test(headers) && /^Subject:/im.test(headers) &&
    headers.split("\n").every((line) => /^(?:[\w-]+:|[ \t])/.test(line));
  return stripSentBody(outlookExport ? normalized.slice(separator + 2) : normalized);
}

/** @param {string} text */
export function reviewWritingFormat(text) {
  const format = detectFormat(text);
  return format === "email" && !sampleImportContent(text, format) ? "blog" : format;
}

/** @param {{content: string, format?: string, kind?: string}[]} samples */
export function existingEmailBodies(samples) {
  return new Set(samples.flatMap(({ content, format, kind }) => {
    const raw = content.trim();
    const body = (format ? format === "email" : kind === "sent" || detectFormat(raw) === "email")
      ? sampleImportContent(raw, "email") : raw;
    return [raw, body].filter(Boolean);
  }));
}

/** @param {string} text */
export function splitWriting(text) {
  const normalized = text.trim().replace(/\r\n?/g, "\n");
  if (!normalized) return [];
  return normalized.split(/\n\s*\n(?:-{3,}|={3,})\s*\n\s*\n/)
    .flatMap((piece) => {
      if (piece.length < 14_000 || detectFormat(piece) !== "blog") return [piece];
      const sections = piece.split(/\n(?=#{1,3}\s)/);
      if (sections.length > 1) return sections.map((section) => section.trim()).filter(Boolean);
      const chunks = [];
      let chunk = "";
      for (const paragraph of piece.split(/\n\s*\n/)) {
        if (chunk && chunk.length + paragraph.length > 9000) {
          chunks.push(chunk);
          chunk = "";
        }
        chunk += (chunk ? "\n\n" : "") + paragraph;
      }
      if (chunk) chunks.push(chunk);
      return chunks;
    }).map((part) => part.trim()).filter(Boolean);
}
