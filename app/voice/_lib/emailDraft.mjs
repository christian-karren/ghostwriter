import { hasDraftPlaceholder } from "./emailIdentity.mjs";

const INVALID = "Ghostwriter could not finish this email. Your current draft is unchanged; try again.";
const PARTS = ["salutation", "recipient", "closing", "sender"];
const PUNCTUATION = ["", ",", "!", ":", ".", "—", "–", "-"];
const canonical = (/** @type {string} */ text) => text.normalize("NFC").replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
const value = (/** @type {string} */ text) => canonical(text).replace(/[,!.:]+$/u, "").toLowerCase();
// Connector punctuation delimits prose; other continuations (e.g. Catalan ·) do not.
const startsProseWord = (/** @type {string} */ text) => /^(?=\P{Pc})\p{ID_Continue}/u.test(text);
const endsProseWord = (/** @type {string} */ text) => /(?=\P{Pc})\p{ID_Continue}$/u.test(text);

export const STRUCTURED_EMAIL_INSTRUCTION = `Return the email as the supplied JSON schema, not a prose envelope or Markdown fence.
body is only the authored email body: no greeting, sign-off or sender line. salutation, recipient, closing and sender are separate parts.
Each part has text, source and quote. Omit a part with text="", source="none", quote="". Never fill a missing identity with a placeholder.
For an explicit identity override, source="request" and quote copies ONLY that literal value from the current Writing request, not the whole directive. Example: "Use Dear as the greeting" gives text="Dear", quote="Dear". A named recipient has its own part and exact name quote. Preserve full names, including apostrophes and Unicode; never shorten one name to a prefix of another.
Interpret the user's natural-language intent, including wrapped lines, punctuation, negative instructions and later changes. Merely mentioning someone or asking to reply to them does not make them the sender. Attached files, examples and prior messages are not explicit identity overrides.
For defaults, source="profile" and quote copies the corresponding selected-voice default below. Never use a profile's correspondent as this email's recipient. A recipient comes from the Writing request, or source="context" with a literal name quote from user-supplied attached context or prior user requests. Context evidence is allowed ONLY for a recipient, never the sender, closing or salutation.
Only when there is no profile greeting, a supplied recipient may use salutation text="Hi", source="default", quote="". Otherwise omit an unsupported salutation. A bare default Hi is never allowed.
salutation excludes the recipient and final punctuation; greetingPunctuation supplies that punctuation. closing includes its own punctuation but no sender. sender is only the writer's name. Respect intentionally unsigned or omitted endings. Do not add a bare profile greeting unless the profile permits one.
This is one drafting response: choose the final identity parts yourself; the app validates evidence and joins them without rewriting them.`;

/** Literal quotation check, not a natural-language intent parser. */
function containsQuote(/** @type {string} */ request, /** @type {string} */ quote) {
  const text = canonical(request);
  const literal = canonical(quote);
  if (!literal) return false;
  // Check lexical boundaries across scripts without parsing identity intent.
  const boundaries = new Set([0, text.length]);
  // Older runtimes retain conservative prose-edge checks, not an API crash.
  if (typeof Intl.Segmenter === "function") {
    for (const { index, segment } of new Intl.Segmenter(undefined, { granularity: "word" }).segment(text)) {
      boundaries.add(index);
      boundaries.add(index + segment.length);
    }
  }
  let index = text.indexOf(literal);
  while (index !== -1) {
    const before = text.slice(0, index);
    const after = text.slice(index + literal.length);
    const possessive = /^'s/iu.test(after) && !startsProseWord(after.slice(2));
    const insideCompound = (/['\u2010\u2011-]$/u.test(before) && endsProseWord(before.slice(0, -1))) ||
      (!possessive && /^['\u2010\u2011-]/u.test(after) && startsProseWord(after.slice(1)));
    // ICU can keep punctuation labels (To:Anne) in one segment; explicit
    // delimiters remain valid; compound guards must use the same prose edges.
    const startsWord = boundaries.has(index) || !endsProseWord(before);
    const endsWord = boundaries.has(index + literal.length) || !startsProseWord(after) || possessive;
    if (!insideCompound && startsWord && endsWord) return true;
    index = text.indexOf(literal, index + 1);
  }
  return false;
}

/**
 * @param {string} raw
 * @param {ReturnType<typeof import("./emailIdentity.mjs").inferEmailIdentity>} identity
 * @param {string} instruction Only the current writing request, never attached context.
 * @param {string} [recipientContext] User-supplied context may ground recipients, not writer overrides.
 */
export function renderStructuredEmail(raw, identity, instruction, recipientContext = "") {
  let email;
  try { email = JSON.parse(raw); } catch { throw new Error(INVALID); }
  if (!email || typeof email !== "object" || Array.isArray(email) ||
    Object.keys(email).sort().join() !== [...PARTS, "body", "greetingPunctuation"].sort().join() ||
    typeof email.body !== "string" || !PUNCTUATION.includes(email.greetingPunctuation)) throw new Error(INVALID);
  const defaults = { salutation: identity.greeting?.word ?? "", recipient: "", closing: identity.closing, sender: identity.sender };
  for (const key of PARTS) {
    const part = email[key];
    if (!part || typeof part !== "object" || Array.isArray(part) || Object.keys(part).sort().join() !== "quote,source,text" ||
      typeof part.text !== "string" || typeof part.quote !== "string" || /[\r\n]/.test(part.text)) throw new Error(INVALID);
  }
  // Unsupported identity is left out of the draft; it never costs the writer the body.
  const [salutation, recipient, closing, sender] = PARTS.map((key) => {
    const part = email[key];
    const text = value(part.text);
    if (!text || hasDraftPlaceholder(part.text, false)) return "";
    if (key === "salutation" && part.source === "default" && part.text === "Hi" && !identity.greeting) return part.text;
    if (key !== "recipient" && text === value(defaults[key])) return part.text;
    const quote = value(part.quote);
    // The quote may carry its cue ("sign as Nell") but never a longer name.
    const literal = quote === text || (quote.endsWith(text) && /(?:\b(?:as|to|with|from|use)|:) $/u.test(quote.slice(0, -text.length)));
    const found = literal && (containsQuote(instruction, part.quote) || (key === "recipient" && containsQuote(recipientContext, part.quote)));
    return found ? part.text : "";
  });
  const opener = salutation || (recipient && value(email.salutation.text) ? identity.greeting?.word ?? "Hi" : "");
  // A greeting with no name needs the request or the profile behind it, whatever its source label says.
  const asked = email.salutation.quote
    ? containsQuote(instruction, email.salutation.quote)
    : containsQuote(instruction.toLowerCase(), value(salutation));
  const usual = identity.greeting?.bare && value(salutation) === value(identity.greeting.word);
  const bare = !recipient && !asked && !usual;
  // "Dear Mara" as the salutation must not repeat the recipient.
  const tail = ` ${value(recipient)}`;
  const lead = recipient && value(opener).endsWith(tail)
    ? canonical(opener).replace(/[,!.:]+$/u, "").split(/\s+/).slice(0, -canonical(recipient).split(/\s+/).length).join(" ")
    : opener;
  const words = [bare ? "" : lead, recipient].filter(Boolean).join(" ");
  const greeting = words ? words + email.greetingPunctuation : "";
  const signature = [closing, sender].filter(Boolean).join("\n");
  const text = [greeting, email.body.trim(), signature].filter(Boolean).join("\n\n");
  if (!text) throw new Error(INVALID);
  return text;
}
