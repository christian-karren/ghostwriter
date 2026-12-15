const GREETING = /^(hi|hey|hello|dear)(?:[ \t]+([^\n]{1,80}?))?([,!])?$/i;
const RECIPIENT_PART = String.raw`(?:\p{Lu}\.|(?:Jr|Sr)\.|\p{Lu}[\p{L}\p{M}'’-]*)`;
const RECIPIENT = new RegExp(String.raw`^(?:(?:Dr|Mr|Mrs|Ms|Mx|Prof)\.[ \t]*)?(?:${RECIPIENT_PART}(?:[ \t]+${RECIPIENT_PART}){0,4}|\p{Ll}[\p{Ll}\p{M}'’-]*)$`, "u");
const CLOSE = /^(?:thanks(?: again)?|thank you|all the best|best(?: regards| wishes)?|kind regards|regards|cheers|sincerely|take care|talk soon|warmly|respectfully)(?:[,!])?$/i;
const NAME = /^\p{Lu}[\p{L}'’.-]{1,24}(?:[ \t]+\p{Lu}[\p{L}'’.-]{1,24})?$/u;
const MARKED_NAME = /^\p{Lu}[\p{L}'’.-]{1,24}(?:[ \t]+\p{Lu}[\p{L}'’.-]{1,24}){0,4}$/u;
const NOT_NAME = /^(?:yes|no|ok(?:ay)?|perfect|great|agreed|absolutely|hello|hi|hey|thanks|thank you|all good|sounds good|i|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i;
const SLOT = /^(?:(?:your|my|their|our|the|client(?:['’]s)?|recipient(?:['’]s)?|sender(?:['’]s)?|customer(?:['’]s)?)\s+)*(?:name|first name|last name|full name|recipient|sender|client|customer|company(?: name)?|organization(?: name)?|business(?: name)?|job title|position|title|location|date|time|date\s*\/\s*time|contact(?: info)?|phone(?: number)?|e-?mail(?: address)?|website|link|url|address|signature|salutation|greeting|subject|topic|product(?: name)?|amount|number|detail[s]?|reason|specifics|tbd|placeholder)$/i;
const PLACEHOLDER = /\[([^\[\]\n]+)\](?!\(|\[|:)|<([^<>\n]+)>|\{\{([^{}\n]+)\}\}|\{([^{}\n]+)\}/g;
export const NO_PLACEHOLDERS = "Never output placeholder fields (for example [Your Name], [Company], [Date], or [insert details]). Omit missing information or write around it. Do not copy placeholders from the examples.";

/** @param {string} line */
function greetingMatch(line) {
  const match = GREETING.exec(line);
  const recipient = match?.[2];
  if (!match || !recipient) return match;
  const [slot] = recipient.matchAll(PLACEHOLDER);
  return RECIPIENT.test(recipient) || (slot?.[0] === recipient && hasDraftPlaceholder(recipient, false)) ? match : null;
}

/** @param {RegExpMatchArray} match */
function placeholderLabel([, square, angle, template, brace]) {
  return (square ?? angle ?? template ?? brace).replace(/[_-]/g, " ").trim();
}

/** @param {string} text @param {boolean} [allowCode] */
export function hasDraftPlaceholder(text, allowCode = true) {
  let fence = "";
  let codeFence = false;
  const prose = (allowCode ? text.split(/\r?\n/).map((line) => {
    if (fence) {
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (closing?.startsWith(fence)) { fence = ""; return ""; }
      return codeFence ? "" : line;
    }
    const opening = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (opening) {
      fence = opening[1];
      codeFence = !/^(?:text|txt|plain(?:text)?|e?mail|markdown|md)$/i.test(opening[2].trim());
      return "";
    }
    return line;
  }).join("\n").replace(/(?<!`)(`+)(?!`)([\s\S]*?)(?<!`)\1(?!`)/g, "") : text)
    .replace(/\b(?:const|let|var)[ \t]+\[[^\]\n]+\](?=[ \t]*=)/g, "");
  return [...prose.matchAll(PLACEHOLDER)].some((match) =>
    match[3] || SLOT.test(placeholderLabel(match)) || /^(?:insert|enter|fill in|add)\s+\S/i.test(placeholderLabel(match)));
}

/** @param {string} line @param {boolean} marked */
const isName = (line, marked) => (marked ? MARKED_NAME : NAME).test(line) && !NOT_NAME.test(line) && !CLOSE.test(line);

/** @param {string} text @param {string} [senderName] */
function closingLines(text, senderName) {
  const lines = text.trimEnd().split(/\r?\n/);
  const last = lines.at(-1)?.trim() ?? "";
  let previousIndex = lines.length - 2;
  while (previousIndex >= 0 && !lines[previousIndex].trim()) previousIndex--;
  const previous = lines[previousIndex]?.trim() ?? "";
  const separated = previousIndex < lines.length - 2;
  const marked = CLOSE.test(previous);
  if (senderName !== undefined && lines.length > 1 && (marked || separated)) {
    const [slot] = last.matchAll(PLACEHOLDER);
    if (slot?.[0] === last && /^(?:(?:insert|enter|add)\s+)?(?:(?:your|my|sender(?:['’]s)?)\s+)?(?:(?:first|last|full)\s+)?name$/i.test(placeholderLabel(slot))) {
      return { body: lines.slice(0, marked ? previousIndex : -1).join("\n"), close: "", name: "" };
    }
  }
  const bareName = separated && isName(last, false) && (senderName === undefined || last === senderName);
  if (lines.length > 1 && (bareName || (marked && isName(last, true)))) {
    return { body: lines.slice(0, marked ? previousIndex : -1).join("\n"), close: marked ? previous : "", name: last };
  }
  if (lines.length > 1 && CLOSE.test(last) && (separated || /[,!]$/.test(last))) {
    return { body: lines.slice(0, -1).join("\n"), close: last, name: "" };
  }
  return { body: text, close: "", name: "" };
}

/** @template T @param {T[]} values */
function preferred(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0];
}

/** @param {{voiceId?: string, format?: string, kind?: string, content: string}[]} samples @param {string} voiceId */
export function inferEmailIdentity(samples, voiceId) {
  const own = [...new Set(samples.filter((s) => (s.voiceId ?? "self") === voiceId &&
    (s.format === "email" || (!s.format && s.kind === "sent"))).map((s) => s.content.trim()).filter(Boolean))];
  const greetings = own.flatMap((text) => {
    const first = text.split(/\r?\n/, 1)[0].trim();
    const match = greetingMatch(first);
    if (!match || (match[2] && hasDraftPlaceholder(match[2]))) return [];
    return [{ word: match[1], punctuation: match[3] ?? "", bare: !match[2] }];
  });
  const chosen = preferred(greetings.map(({ word }) => word.toLowerCase()))?.[0];
  const matching = greetings.filter(({ word }) => word.toLowerCase() === chosen);
  const greeting = matching.length && greetings.length * 2 >= own.length ? {
    word: matching[0].word, punctuation: preferred(matching.map(({ punctuation }) => punctuation))?.[0] ?? "",
    bare: matching.filter((entry) => entry.bare).length * 2 >= matching.length,
  } : undefined;
  const endings = own.map((text) => closingLines(text));
  const matchingName = preferred(endings.filter(({ name }) => name).map(({ name }) => name));
  const name = matchingName && (matchingName[1] >= 2 || endings.some((entry) => entry.name === matchingName[0] && entry.close))
    ? matchingName[0] : "";
  const close = preferred(endings.filter((entry) => entry.name === name).map((entry) => entry.close))?.[0] ?? "";
  return { greeting, signature: [close, name].filter(Boolean).join("\n") };
}

/** @param {ReturnType<typeof inferEmailIdentity>} identity */
export function emailIdentityInstruction({ greeting, signature }) {
  return [
    greeting ? `By default, use the selected voice's greeting register: ${JSON.stringify(greeting.word + greeting.punctuation)}. ${greeting.bare ? "A bare greeting is acceptable." : "Use it only with a recipient name explicitly supplied for this email."}` : "Without an explicit greeting instruction or supplied recipient, start directly.",
    signature ? `If a sign-off is appropriate, default to this source-backed sign-off: ${JSON.stringify(signature)}. Respect requests to omit the sign-off.` : "Without a sender identity supplied for this email, omit the sign-off and sender name.",
    "Explicit user instructions about the greeting, sender name or sign-off override these defaults.",
    "Never infer a recipient name from the writing examples or invent an identity.",
  ].join(" ");
}

/** @param {string} text */
const identityText = (text) => text.normalize("NFC").replace(/[‘’]/g, "'");

/** @param {string} value @param {string} instruction @param {"greeting" | "signature"} kind */
function requestedIdentity(value, instruction, kind) {
  if (!value || hasDraftPlaceholder(value, false)) return false;
  const normalize = (/** @type {string} */ text) => identityText(text).replace(/["“”]/g, "").replace(/[,!]/g, " ").replace(/\s+/g, " ").trim();
  const part = normalize(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const label = kind === "greeting" ? "greeting|salutation|opening" : "signature|sign(?:-|\\s+)?off|closing|sender(?: name)?";
  const subject = "(?: (?:it|(?:the|this|my) (?:email|message|reply)))?";
  const connector = " (?:as|of|with|using)";
  const action = kind === "greeting" ? `(?:start|begin|open)${subject}(?:${connector})?`
    : `(?:sign(?:(?:-|\\s+)?off)?${subject}(?: off)?(?:${connector})?|(?:end|finish|close)${subject}(?:${connector}|\\s*[:=]))`;
  const command = `(?:${action}|(?:use|keep)(?: the| my| this)? (?:${label})(?:${connector})?${kind === "signature" ? "|my (?:full )?name(?: is)?" : ""})`;
  const input = identityText(instruction).replace(/["“”]/g, "").split(/\r?\n/).map((line) => line.replace(/[ \t]+/g, " ").trim()).join("\n");
  const valuePattern = part.replace(/ /g, "[\\s,!]+");
  const boundary = "(?=$|[,!.?;:]|['’](?!\\p{L})|\\s+(?:as|of|with|using|and|but|please|only|without|for|exactly|then)\\b)";
  const patterns = [
    `\\b${command}[\\s,:=!]*['’]?${valuePattern}${boundary}`,
    `\\b(?:use|keep)\\s+['’]?${valuePattern}[\\s,!]*['’]?\\s+as (?:the |my |this )?(?:${label})\\b`,
    `(?:^|[.!?;\\n])\\s*(?:${label})\\s*[:=]\\s*['’]?${valuePattern}${boundary}`,
    `(?:^|[.!?;\\n])\\s*(?:${label})\\s+['’]?${valuePattern}['’]?\\s*(?=$|[.!?;\\n])`,
  ];
  const matches = patterns.flatMap((pattern) => [...input.matchAll(new RegExp(pattern.replace(/ /g, "\\s+"), "giu"))])
    .sort((a, b) => a.index - b.index || b[0].length - a[0].length);
  const directives = /** @type {RegExpExecArray[]} */ ([]);
  for (const match of matches) {
    const previous = directives.at(-1);
    // A nested field must not escape the polarity of its enclosing command.
    if (!previous || match.index >= previous.index + previous[0].length) directives.push(match);
  }
  const match = directives.at(-1);
  const start = match && match.index + match[0].search(/\p{L}/u);
  return Boolean(match && !/(?:\bdo\s+not|\bdon['’]t|\bnever|\bavoid)\s*$/i.test(input.slice(0, start)));
}

/** @param {string} text @param {ReturnType<typeof inferEmailIdentity>} identity @param {string} [userInput] @param {string} [instruction] */
export function applyEmailIdentity(text, { greeting, signature }, userInput = "", instruction = userInput) {
  userInput = identityText(userInput);
  const lines = text.trimStart().split(/\r?\n/);
  const match = greetingMatch(lines[0]?.trim() ?? "");
  if (match) {
    lines.shift();
    const name = match[2] && identityText(match[2].trim());
    const supplied = name && !hasDraftPlaceholder(name) &&
      new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(userInput);
    const requested = requestedIdentity(match[0], instruction, "greeting");
    const register = requestedIdentity(match[1], instruction, "greeting");
    if (requested || (!greeting && supplied) || (register && (!name || supplied))) {
      lines.unshift(match[0]);
    } else if (!register && greeting && (supplied || greeting.bare)) {
      lines.unshift(greeting.word + (supplied ? " " + name : "") + greeting.punctuation);
    }
  }
  const draft = lines.join("\n").trim();
  const ending = closingLines(draft, signature.split("\n").at(-1) ?? "");
  const body = ending.body.trim();
  const last = signature.split("\n").at(-1) ?? "";
  const sourceClose = CLOSE.test(last) ? last : signature.split("\n").slice(0, -1).join("\n");
  const sourceName = CLOSE.test(last) ? "" : last;
  const suppliedSignature = ending.name && requestedIdentity([ending.close, ending.name].filter(Boolean).join("\n"), instruction, "signature");
  const suppliedName = ending.name && (suppliedSignature || requestedIdentity(ending.name, instruction, "signature"));
  const suppliedClose = ending.close && (suppliedSignature || requestedIdentity(ending.close, instruction, "signature"));
  if (body && (suppliedName || suppliedClose)) {
    const close = ending.close ? suppliedClose ? ending.close : sourceClose || (!signature ? ending.close : "") : "";
    const name = ending.name ? suppliedName ? ending.name : sourceName : "";
    return body + "\n\n" + [close, name].filter(Boolean).join("\n");
  }
  const normalized = ending.close && !ending.name ? sourceClose : signature;
  return body && normalized && ending.body !== draft ? body + "\n\n" + normalized : body;
}
