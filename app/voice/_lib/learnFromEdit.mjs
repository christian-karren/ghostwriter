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
