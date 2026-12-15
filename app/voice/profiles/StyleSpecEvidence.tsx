import type { StyleSpec } from "../_lib/styleSpec.mjs";

export function StyleSpecEvidence({ spec }: { spec: StyleSpec }) {
  const { sentence, paragraph } = spec.targets;
  return <div>
    <h3>Style spec</h3>
    <p className="profiles-meta">
      {[sentence.count && `${sentence.median} words / sentence`, paragraph.count && `${paragraph.median} words / paragraph`]
        .filter(Boolean).join(" · ")}
    </p>
    {spec.rules.length > 0 && <details>
      <summary>{spec.rules.length} patterns</summary>
      <ul>{spec.rules.map(({ id, instruction, count, evidence }) => <li key={id}>
        <details>
          <summary>{instruction} · {count}</summary>
          {evidence.map(({ source, quote }) => <blockquote key={source}>{quote}</blockquote>)}
        </details>
      </li>)}</ul>
    </details>}
  </div>;
}
