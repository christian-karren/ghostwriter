const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu;
const SENTENCES = new Intl.Segmenter("en", { granularity: "sentence" });
const FUNCTION_WORDS = "a an and are as at be but by can could for from had has have he her him his i if in is it its may me more my no not of on one or our she so than that the their them then there these they this those to too up us was we were what when where which who will with would you your".split(" ");
const PUNCTUATION = /[.,:;!?—–()“”"']/g;
const words = (text) => text.toLowerCase().match(WORD) ?? [];
const l1 = (a, b) => a.reduce((total, value, i) => total + Math.abs(value - b[i]), 0) / 2;

export function features(text) {
  const tokens = words(text);
  const lengths = [...SENTENCES.segment(text)].map(({ segment }) => words(segment).length).filter(Boolean);
  const punctuation = text.match(PUNCTUATION) ?? [];
  return {
    sentenceLength: lengths.reduce((a, b) => a + b, 0) / Math.max(1, lengths.length),
    punctuation: [...".,:;!?—–()“”\"'"].map((mark) => punctuation.filter((p) => p === mark).length / Math.max(1, tokens.length)),
    functionWords: FUNCTION_WORDS.map((word) => tokens.filter((token) => token === word).length / Math.max(1, tokens.length)),
  };
}

export function styleDistance(draft, original) {
  const a = features(draft);
  const b = features(original);
  const sentence = Math.abs(a.sentenceLength - b.sentenceLength);
  return { sentence, punctuation: 100 * l1(a.punctuation, b.punctuation), functionWords: 100 * l1(a.functionWords, b.functionWords) };
}
