/** @param {string} text */
const words = (text) => text.trim().split(/\s+/).filter(Boolean);

/** @param {string} text */
const paragraphs = (text) => text.trim().split(/\r?\n[ \t]*\r?\n/).map((part) => words(part).join(" ")).filter(Boolean);

/** @param {string[]} before @param {string[]} after */
function movedWords(before, after) {
  const positions = new Map();
  before.forEach((paragraph, index) => {
    if (!positions.has(paragraph)) positions.set(paragraph, []);
    positions.get(paragraph).push(index + 1);
  });
  const seen = new Map();
  const bestPrefix = new Array(before.length + 1).fill(0);
  let matched = 0;
  let ordered = 0;
  for (const paragraph of after) {
    const occurrence = seen.get(paragraph) ?? 0;
    seen.set(paragraph, occurrence + 1);
    const position = positions.get(paragraph)?.[occurrence];
    if (position === undefined) continue;
    const weight = words(paragraph).length;
    matched += weight;
    let prefix = 0;
    for (let i = position - 1; i > 0; i -= i & -i) prefix = Math.max(prefix, bestPrefix[i]);
    const score = prefix + weight;
    for (let i = position; i < bestPrefix.length; i += i & -i) bestPrefix[i] = Math.max(bestPrefix[i], score);
    ordered = Math.max(ordered, score);
  }
  return matched - ordered;
}

/** @param {string} draft @param {string} final */
export function shouldLearnFromEdit(draft, final) {
  const before = words(draft);
  const after = words(final);
  if (!before.length || !after.length) return false;

  const frequencies = new Map();
  for (const word of before) frequencies.set(word, (frequencies.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of after) {
    const count = frequencies.get(word) ?? 0;
    if (!count) continue;
    shared++;
    frequencies.set(word, count - 1);
  }
  const total = Math.max(before.length, after.length);
  if ((total - shared) / total > 0.1) return true;
  const moved = movedWords(paragraphs(draft), paragraphs(final));
  return moved >= 3 && moved / total > 0.1;
}

/** @param {string} draft @param {string} final */
export function hasEditableChange(draft, final) {
  const before = words(draft).join(" ");
  const after = words(final).join(" ");
  return !!before && !!after && before !== after;
}

/** @param {string} value */
const excerpt = (value) => value.length > 240 ? value.slice(0, 237) + "…" : value;

/** @param {string} draft @param {string} final @param {import("./types").WritingFormat} format */
export function proposeEditPreference(draft, final, format) {
  if (!hasEditableChange(draft, final)) return null;

  const oldWords = words(draft);
  const newWords = words(final);
  let start = 0;
  let end = 0;
  const limit = Math.min(oldWords.length, newWords.length);
  while (start < limit && oldWords[start] === newWords[start]) start++;
  while (end < limit - start && oldWords[oldWords.length - 1 - end] === newWords[newWords.length - 1 - end]) end++;
  const removed = oldWords.slice(start, oldWords.length - end).join(" ");
  const added = newWords.slice(start, newWords.length - end).join(" ");
  const before = excerpt(removed);
  const after = excerpt(added);
  const isShort = Math.max(words(removed).length, words(added).length) <= 8;

  if (format === "email") {
    const pleasantry = /^(?:(?:hi|hello|dear|hey)[^\n]*[,!:][ \t]*\n\s*)?((?:i )?hope (?:this finds you well|you(?:['’]re| are) (?:doing )?well)[.!]?(?=\s|$))/i;
    const original = draft.trim().match(pleasantry)?.[1];
    if (original && !pleasantry.test(final.trim())) {
      return { summary: "You removed the opening pleasantry.", rule: "Start future emails with the request instead of an opening pleasantry.", before, after };
    }

    const signOff = /(?:^|\n)[ \t]*((?:best(?: regards| wishes)?|(?:kind|warm) regards|regards|sincerely|warmly|cheers|thanks|thank you|take care),)[ \t]*(?:\r?\n[^\n]+){0,4}\s*$/i;
    const oldSignOff = draft.match(signOff)?.[1];
    const newSignOff = final.match(signOff)?.[1];
    if (oldSignOff && oldSignOff.toLowerCase() !== newSignOff?.toLowerCase()) {
      return {
        summary: newSignOff ? "You changed the email sign-off." : "You removed the email sign-off.",
        rule: newSignOff ? `Sign off with “${newSignOff}” instead of “${oldSignOff}”.` : `Avoid signing off with “${oldSignOff}”.`,
        before: isShort ? oldSignOff : before,
        after: isShort && newSignOff ? newSignOff : after,
      };
    }
  }

  if (isShort && before && after) {
    return { summary: "You changed the wording.", rule: `Prefer “${after}” to “${before}” in similar contexts.`, before, after };
  }
  if (isShort && before) {
    return { summary: "You cut some wording.", rule: `Avoid using “${before}” when it is not needed.`, before, after };
  }
  if (isShort && after) {
    return { summary: "You added some wording.", rule: `Use wording like “${after}” when it fits the context.`, before, after };
  }
  let rule = "";
  if (movedWords(paragraphs(draft), paragraphs(final)) > 0) {
    rule = "Lead with the main point before background context.";
  } else if (newWords.length < oldWords.length * 0.8) {
    rule = "Keep similar drafts more concise and cut extra setup.";
  }
  return { summary: "You made a larger revision.", rule, before, after };
}
