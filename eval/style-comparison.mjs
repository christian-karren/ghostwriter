import { readFileSync } from "node:fs";
import { scopedSystemPrompt } from "../app/voice/_lib/scopedVoice.mjs";
import { compileStyleSpec } from "../app/voice/_lib/styleSpec.mjs";

export function expandHoldout(manifest, readArticle) {
  const plan = JSON.parse(readFileSync(new URL("./ben-expanded-cases.json", import.meta.url), "utf8"));
  const passages = (s) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const used = manifest.cases.map(({ real }) => passages(real));
  const training = manifest.samples.map(({ content }) => passages(content));
  const extra = plan.map(([slug, indices, brief]) => {
    const article = readArticle(slug);
    const paragraphs = article.content.split(/\n\s*\n/);
    if (!indices.every((i) => paragraphs[i]?.trim())) throw new Error(`Missing excerpt: ${slug}`);
    const chosen = indices.map((i) => paragraphs[i].trim());
    if (chosen.some((part) => [...used, ...training].some((previous) => previous.includes(passages(part))))) {
      throw new Error(`Overlapping excerpts: ${slug}`);
    }
    const real = chosen.join("\n\n");
    used.push(passages(real));
    return { id: `${slug}-${indices[0]}`, source: article.source, format: article.format, brief, real, fresh: true };
  });
  return [...manifest.cases, ...extra];
}

export function comparisonPrompt(options, arm, spec) {
  if (arm === "spec-only") return scopedSystemPrompt({
    format: options.format, query: options.query, samples: [], styleSpec: compileStyleSpec(spec),
  });
  const baseline = scopedSystemPrompt(options);
  return arm === "retrieval+spec" ? `${baseline}\n\nFormat style spec:\n${compileStyleSpec(spec)}` : baseline;
}

export function pairedFooling(results) {
  const bySource = new Map();
  let wins = 0, losses = 0;
  for (const { source, baseline, candidate } of results) {
    const change = Number(candidate) - Number(baseline);
    wins += Number(change > 0);
    losses += Number(change < 0);
    bySource.set(source, (bySource.get(source) ?? 0) + change);
  }
  const changes = [...bySource.values()].filter(Boolean);
  const observed = wins - losses;
  let extreme = 0, total = 0;
  function flip(i, sum) {
    if (i === changes.length) {
      total++;
      extreme += Number(Math.abs(sum) >= Math.abs(observed));
      return;
    }
    flip(i + 1, sum + changes[i]);
    flip(i + 1, sum - changes[i]);
  }
  flip(0, 0);
  return { wins, losses, ties: results.length - wins - losses, articles: bySource.size, p: extreme / total };
}
