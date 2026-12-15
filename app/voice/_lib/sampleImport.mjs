import { isReplyAttribution, stripSentBody } from "./sentMail.mjs";

/** @param {string} name */
export function authorSlug(name) {
  return name.trim().normalize("NFKC").toLowerCase()
    .replace(/\p{Script=Latin}+/gu, (word) => word.normalize("NFKD").replace(/\p{M}/gu, ""))
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
}

/** @param {string} text */
export function detectFormat(text) {
  const trimmed = text.trim();
  if (/^#{1,6}\s/m.test(trimmed)) return "blog";
  if (/^(?:hi|hey|hello|dear)\b[^\n]*[,!:][ \t]*\r?\n/i.test(trimmed) ||
    /^(?:From|To|Subject):\s|^(?:Sent from my\b|Get Outlook for\b)/im.test(trimmed) ||
    trimmed.split(/\r?\n/).some(isReplyAttribution)) return "email";
  if (/^\s*```/m.test(trimmed)) return "blog";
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
