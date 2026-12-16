"use client";

import { useEffect, useState } from "react";
import { listStarleeRecent, type StarleeSave } from "../_lib/starlee";

export function StarleePicker({ attached, busy, attaching, onAttach }: {
  attached: Set<string>;
  busy: boolean;
  attaching: boolean;
  onAttach: (ids: string[]) => Promise<void>;
}) {
  const [range, setRange] = useState("3");
  const [attempt, setAttempt] = useState(0);
  const [items, setItems] = useState<StarleeSave[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [attachError, setAttachError] = useState("");

  useEffect(() => {
    let active = true;
    void listStarleeRecent(range === "recent" ? { limit: 20 } : { days: Number(range) }).then(
      ({ items }) => { if (active) { setItems(items); setLoading(false); } },
      (error: Error) => { if (active) { setListError(error.message); setLoading(false); } },
    );
    return () => { active = false; };
  }, [range, attempt]);

  function reload() {
    setLoading(true);
    setItems([]);
    setSelected([]);
    setListError("");
    setAttachError("");
  }

  const pending = selected.filter((id) => !attached.has(id));
  async function attach() {
    setAttachError("");
    try {
      await onAttach(pending);
      setSelected([]);
    } catch (error) {
      setAttachError(error instanceof Error ? error.message : "Could not attach these articles.");
    }
  }

  return <section id="studio-starlee" className="studio-starlee" aria-label="Starlee library">
    <header><strong>Starlee library</strong>
      <select aria-label="Starlee date range" value={range} disabled={busy} onChange={(event) => { reload(); setRange(event.target.value); }}>
        <option value="3">Last 3 days</option>
        <option value="7">Last 7 days</option>
        <option value="recent">Recent 20</option>
      </select>
    </header>
    {loading ? <p role="status">Loading saves…</p> : listError ? <>
      <p className="studio-error" role="alert">{listError}</p>
      <button type="button" className="studio-button" disabled={busy} onClick={() => { reload(); setAttempt(attempt + 1); }}>Retry</button>
    </> : items.length === 0 ? <p>No saves in this range.</p> : <>
      <ul>{items.map((item) => <li key={item.id}><label>
        <input type="checkbox" checked={attached.has(item.id) || selected.includes(item.id)} disabled={busy || attached.has(item.id)}
          onChange={(event) => {
            const checked = event.target.checked;
            setAttachError("");
            setSelected((ids) => checked ? [...ids, item.id] : ids.filter((id) => id !== item.id));
          }} />
        <span>{item.title}<small>{[item.site, item.savedAt?.slice(0, 10), attached.has(item.id) && "Attached"].filter(Boolean).join(" · ")}</small></span>
      </label></li>)}</ul>
      {attachError && <p className="studio-error" role="alert">{attachError}</p>}
      <button type="button" className="studio-button" disabled={busy || pending.length === 0}
        onClick={() => void attach()}>{attaching ? "Reading articles…" : attachError ? "Retry attachment" : "Attach selected"}</button>
    </>}
  </section>;
}
