export const STARLEE_CONTEXT_PREFIX = "starlee:";
export const CONTEXT_LIMIT = 80_000;

export function starleeContextName(article) {
  return `Starlee: ${article.title.trim() || "Untitled article"}`;
}

export function formatStarleeArticleContext(article) {
  const metadata = [
    article.author && `By ${article.author}`, article.site,
    article.savedAt && `Saved ${article.savedAt.slice(0, 10)}`, article.url,
  ].filter(Boolean).join(" · ");
  return [`# ${article.title.trim() || "Untitled article"}`, metadata, article.text.trim()].filter(Boolean).join("\n\n");
}

export function appendStarleeContext(context, articles) {
  const attachments = [...context];
  let size = context.reduce((total, item) => total + item.text.length, 0);
  for (const article of articles) {
    const id = STARLEE_CONTEXT_PREFIX + article.id;
    if (attachments.some((item) => item.id === id)) continue;
    if (!article.text.trim()) throw new Error("That Starlee article has no saved text.");
    const text = formatStarleeArticleContext(article);
    size += text.length;
    if (size > CONTEXT_LIMIT) throw new Error("Context limit is 80,000 characters. Select fewer articles or remove an attachment.");
    attachments.push({ id, name: starleeContextName(article), text });
  }
  return attachments;
}
