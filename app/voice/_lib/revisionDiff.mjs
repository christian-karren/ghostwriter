const TOKEN = /\s+|(?:(?<![\p{L}\p{N}])[+−-])?[$€£]?\p{N}+(?:[.,:/-]\p{N}+)*(?:%|[ap]\.?m\.?(?!\p{L}))?|\p{L}+(?:['’]\p{L}+)*|[^]/gu;
const DETAILS = /(?:(?<![\p{L}\p{N}])[+−-])?[$€£]?\p{N}+(?:[.,:/-]\p{N}+)*(?:\s?[ap]\.?m\.?(?!\p{L})|%)?|\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|will|won['’]t|promise|confirm|deliver|ship|deadline|agree|guarantee|commit)\b/giu;
const CAPITALIZED = /\p{Lu}[\p{L}\p{M}]*/gu;
const MAX_LCS_CELLS = 4_000_000;

/** @param {string} text */
function factRanges(text) {
  const facts = [...text.matchAll(DETAILS)];
  const detailStarts = new Set(facts.map(({ index }) => index));
  for (const match of text.matchAll(CAPITALIZED)) {
    const word = match[0];
    let previous = match.index - 1;
    while (previous >= 0 && /\s/.test(text[previous])) previous--;
    if (word !== "I" && !detailStarts.has(match.index) && previous >= 0 && !/[.!?]/.test(text[previous]) && !/[\p{L}\p{M}]/u.test(text[match.index - 1] ?? "")) facts.push(match);
  }
  return facts.sort((a, b) => a.index - b.index);
}

/** @param {string} baseText @param {string} revisedText */
export function diffRevision(baseText, revisedText) {
  if (baseText === revisedText) return {
    segments: baseText ? [{ kind: /** @type {const} */ ("same"), text: baseText }] : [],
    changedFacts: [],
    hasChanges: false,
  };
  /** @type {{kind: "same" | "add" | "del", text: string, fact?: boolean}[]} */
  const segments = [];
  const changedFacts = new Set();
  let baseOffset = 0;
  let revisedOffset = 0;
  let baseFacts = factRanges(baseText);
  let revisedFacts = factRanges(revisedText);
  let baseFact = 0;
  let revisedFact = 0;

  /** @param {"same" | "add" | "del"} kind @param {string} text */
  function append(kind, text) {
    if (!text) return;
    let fact = false;
    if (kind !== "same") {
      const offset = kind === "del" ? baseOffset : revisedOffset;
      const facts = kind === "del" ? baseFacts : revisedFacts;
      let i = kind === "del" ? baseFact : revisedFact;
      while (i < facts.length && facts[i].index + facts[i][0].length <= offset) i++;
      if (kind === "del") baseFact = i; else revisedFact = i;
      while (i < facts.length && facts[i].index < offset + text.length) {
        fact = true;
        changedFacts.add(facts[i++][0]);
      }
    }
    if (kind !== "add") baseOffset += text.length;
    if (kind !== "del") revisedOffset += text.length;
    const last = segments.at(-1);
    if (last?.kind === kind && Boolean(last.fact) === fact) last.text += text;
    else segments.push(fact ? { kind, text, fact } : { kind, text });
  }

  const base = baseText.match(TOKEN) ?? [];
  const revised = revisedText.match(TOKEN) ?? [];
  let start = 0;
  while (start < base.length && base[start] === revised[start]) start++;
  let endBase = base.length;
  let endRevised = revised.length;
  while (endBase > start && endRevised > start && base[endBase - 1] === revised[endRevised - 1]) {
    endBase--; endRevised--;
  }
  append("same", base.slice(0, start).join(""));
  const height = endBase - start + 1;
  const width = endRevised - start + 1;
  if (height === 1 || width === 1 || height * width > MAX_LCS_CELLS) {
    const deleted = base.slice(start, endBase).join("");
    const added = revised.slice(start, endRevised).join("");
    if (deleted && added) {
      baseFacts = baseFacts.filter((fact) => fact.index < baseOffset + deleted.length && fact.index + fact[0].length > baseOffset);
      revisedFacts = revisedFacts.filter((fact) => fact.index < revisedOffset + added.length && fact.index + fact[0].length > revisedOffset);
      const balance = new Map();
      for (const [fact] of baseFacts) balance.set(fact, (balance.get(fact) ?? 0) - 1);
      for (const [fact] of revisedFacts) balance.set(fact, (balance.get(fact) ?? 0) + 1);
      baseFacts = baseFacts.filter(([fact]) => balance.get(fact) < 0);
      revisedFacts = revisedFacts.filter(([fact]) => balance.get(fact) > 0);
    }
    append("del", deleted);
    append("add", added);
  } else {
    const lcs = new Uint32Array(height * width);
    for (let i = height - 2; i >= 0; i--) {
      for (let j = width - 2; j >= 0; j--) {
        const index = i * width + j;
        lcs[index] = base[start + i] === revised[start + j] ? 1 + lcs[index + width + 1] :
          Math.max(lcs[index + width], lcs[index + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < height - 1 || j < width - 1) {
      if (i < height - 1 && j < width - 1 && base[start + i] === revised[start + j]) {
        append("same", base[start + i++]); j++;
      } else if (j === width - 1 || (i < height - 1 && lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])) {
        append("del", base[start + i++]);
      } else append("add", revised[start + j++]);
    }
  }
  append("same", base.slice(endBase).join(""));
  return { segments, changedFacts: [...changedFacts], hasChanges: true };
}
