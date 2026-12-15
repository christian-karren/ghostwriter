import { stripSentBody } from "./sentMail.mjs";

/** @param {string} name */
export function authorSlug(name) {
  return name.trim().normalize("NFKC").toLowerCase()
    .replace(/\p{Script=Latin}+/gu, (word) => word.normalize("NFKD").replace(/\p{M}/gu, ""))
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
}

/** @param {string} text */
export function detectFormat(text) {
  const trimmed = text.trim();
  if (/^(?:From|To|Subject):\s|^(?:hi|hey|hello|dear)\b[^\n]*[,!:]\s*\n|^On .+\bwrote:\s*$|^(?:Sent from my\b|Get Outlook for\b)/im.test(trimmed)) return "email";
  if (!/\n\s*\n|^#{1,6}\s/m.test(trimmed) && Array.from(trimmed).length <= 280) return "tweet";
  return "blog";
}

/** @param {string} text @param {string} format */
export function sampleImportContent(text, format) {
  return format === "email" ? stripSentBody(text) : text.trim();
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
