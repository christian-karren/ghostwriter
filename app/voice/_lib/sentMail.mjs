import PostalMime from "postal-mime";

const QUOTE_BLOCK = /^(?:\s*-{2,}\s*(?:Original Message|Forwarded (?:message|by))\b|\s*Begin forwarded message:\s*$)/i;
const ATTRIBUTION = /^\s*On\s.+\bwrote:\s*$/i;
const ATTRIBUTION_DETAIL = /<[^<>\s@]+@[^<>\s@]+>|\b(?:19|20)\d{2}\b|\b\d{1,2}[:.]\d{2}\b|\b\d{1,2}[/-]\d{1,2}\b|\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2}\b/i;
const SIGNATURE = /^(?:--(?:\s|$)|Sent from my\b|Get Outlook for\b|This (?:e-?mail|message) (?:and any attachments|is confidential)\b)/i;
const MBOX_SEPARATOR = /^From (?:\S+@\S+|MAILER-DAEMON|-) (?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}[^\r\n]*|\d{4}-\d{2}-\d{2}[^\r\n]*)\r?$/gim;

/** @param {string} line */
export function isReplyAttribution(line) {
  return ATTRIBUTION.test(line) && ATTRIBUTION_DETAIL.test(line);
}

/** @param {string} source */
export function isMbox(source) {
  return source.search(MBOX_SEPARATOR) !== -1;
}

/** @param {string} source */
export function hasLeadingMailHeaders(source) {
  const [headers] = source.trimStart().replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/, 1);
  const lines = headers.split("\n");
  return lines.every((line, index) => /^[\w-]+:/.test(line) || (index > 0 && /^[ \t]/.test(line))) &&
    lines.some((line) => /^From:[ \t]*\S/i.test(line)) &&
    lines.filter((line) => /^[\w-]+:/.test(line)).length > 1;
}

/** @param {string} body @param {boolean} [fromMbox] */
export function stripSentBody(body, fromMbox = false) {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const output = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const outlookQuote = /^\s*From:\s*\S/i.test(line) &&
      lines.slice(i + 1, i + 6).filter((next) => /^\s*(?:Sent|Date|To|Subject):/i.test(next)).length >= 2;
    if (QUOTE_BLOCK.test(line) || outlookQuote || SIGNATURE.test(line.trim())) break;
    if (/^\s*>/.test(line) && !(fromMbox && /^>+From /.test(line))) continue;
    const attributionLines = /^\s*On\s/i.test(line) && (/\bwrote:\s*$/i.test(line) ? [1] : [2]).find((length) => {
      const parts = lines.slice(i, i + length);
      if (parts.length !== length || parts.some((part) => /^\s*>/.test(part))) return false;
      const attribution = parts.join(" ");
      return isReplyAttribution(attribution);
    });
    if (attributionLines) {
      const firstQuotedLine = lines.slice(i + attributionLines).find((next) => next.trim());
      if (!firstQuotedLine || !/^\s*>/.test(firstQuotedLine)) break;
      i += attributionLines - 1;
      continue;
    }
    output.push(line);
  }
  return output.join("\n").trim();
}

/** @param {string} html */
function htmlText(html) {
  return html
    .replace(/<(?:blockquote|div\b[^>]*(?:gmail_quote|gmail_signature|divRplyFwdMsg))\b[\s\S]*/i, "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\b[^>]*>|<\/(?:p|div|li)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (entity) => {
      const key = entity.slice(1, -1).toLowerCase();
      if (key.startsWith("#")) {
        const code = key.startsWith("#x") ? parseInt(key.slice(2), 16) : Number(key.slice(1));
        return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
      }
      return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " })[key] ?? entity;
    });
}

/** @param {string} value */
export function senderAddresses(value) {
  return new Set(value.toLowerCase().split(/[;,\s]+/).filter((address) => /^[^@<>\s]+@[^@<>\s]+\.[^@<>\s]+$/.test(address)));
}

/** @param {string} source @param {Uint8Array | null} bytes @param {boolean} fromMbox */
function unescapeMessage(source, bytes, fromMbox) {
  if (!fromMbox) return bytes ?? source;
  const escapedFrom = /^>(?=>*From )/gm;
  if (!bytes) return source.replace(escapedFrom, "");
  const offsets = [...source.matchAll(escapedFrom)].map((match) => match.index);
  if (!offsets.length) return bytes;
  const unescaped = new Uint8Array(bytes.length - offsets.length);
  let start = 0;
  for (const [removed, offset] of offsets.entries()) {
    unescaped.set(bytes.subarray(start, offset), start - removed);
    start = offset + 1;
  }
  unescaped.set(bytes.subarray(start), start - offsets.length);
  return unescaped;
}

/** @param {string | Uint8Array} input */
function* messages(input) {
  const bytes = typeof input === "string" ? null : input;
  const source = typeof input === "string" ? input : new TextDecoder("iso-8859-1").decode(input);
  let start = 0;
  let fromMbox = false;
  const slice = (end = source.length) => ({
    raw: unescapeMessage(source.slice(start, end), bytes?.subarray(start, end) ?? null, fromMbox),
    fromMbox,
  });
  for (const match of source.matchAll(MBOX_SEPARATOR)) {
    if (match.index > start) yield slice(match.index);
    start = match.index + match[0].length;
    if (source[start] === "\n") start++;
    fromMbox = true;
  }
  if (start < source.length) yield slice();
}

/** @param {string | Uint8Array} source @param {Set<string>} addresses @param {{ limit?: number, existing?: Set<string> }} [options] */
export async function parseSentMail(source, addresses, { limit = 30, existing } = {}) {
  if (!addresses.size) throw new Error("Enter your sending email address to import only your messages.");
  const normalized = typeof source === "string" ? source.replace(/\r\n?/g, "\n").replace(/^\uFEFF/, "") : source;
  const result = [];
  const seen = new Set(existing);
  for (const { raw, fromMbox } of messages(normalized)) {
    const email = await PostalMime.parse(raw);
    if (!addresses.has(email.from?.address?.toLowerCase() ?? "")) continue;
    const content = stripSentBody(email.text || htmlText(email.html || ""), fromMbox);
    if (!content || seen.has(content)) continue;
    seen.add(content);
    const sourceDate = Date.parse(email.date ?? "");
    result.push({ name: email.subject?.trim() || "Sent message", content, ...(Number.isFinite(sourceDate) ? { sourceDate } : {}) });
    if (result.length >= limit) break;
  }
  return result;
}
