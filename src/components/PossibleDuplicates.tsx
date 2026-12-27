"use client";

import { useEffect, useState } from 'react';
import type { duplicateReport, ReviewAction } from '@/lib/listing-merges';

type Report = Awaited<ReturnType<typeof duplicateReport>>;
const endpoint = '/api/admin/duplicates';

export function PossibleDuplicates() {
  const [report, setReport] = useState<Report>();
  const [ids, setIds] = useState<string[]>([]);
  const [keep, setKeep] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [undoId, setUndoId] = useState('');

  useEffect(() => {
    fetch(endpoint, {cache: 'no-store'}).then(res => {
      if (!res.ok) throw Error();
      return res.json();
    }).then(setReport).catch(() => setError('Unable to load listings. Refresh the dashboard.'));
  }, []);

  const listings = report?.listings ?? [];
  const pair = ids.map(id => listings.find(c => c.id === id));
  const selected = pair.find(c => c?.id === keep);
  const other = pair.find(c => c?.id !== keep);
  const ready = pair.every(Boolean) && ids[0] !== ids[1];

  function choose(next: string[]) {
    setIds(next);
    setKeep('');
    setError('');
  }

  async function decide(action: ReviewAction['action']) {
    const [a,b] = action === 'merge' ? [selected, other] : pair;
    if (!a || !b || !ready || busy) return;
    if (action === 'merge' && !confirm(
      `Merge “${b.name}” into “${a.name}”?\n\n/contractors/${b.id} will redirect to /contractors/${a.id}. You can undo this in Merge history.`
    )) return;
    setUndoId('');
    await submit({action, keep:a.id, retire:b.id, keepVersion:a.version, retireVersion:b.version});
  }

  async function submit(body: ReviewAction | {action:'undo'; id:string}) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch(endpoint, {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || 'Refresh the dashboard and try again.');
        setBusy(false);
        return;
      }
      window.location.reload();
    } catch {
      setError('Could not confirm the result. Refresh before trying again.');
      setBusy(false);
    }
  }

  return (
    <>
    <section className="mb-4 rounded-xl border border-slate-200 bg-white p-5 text-sm shadow-sm" aria-labelledby="duplicates-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="duplicates-heading" className="text-lg font-bold">Possible duplicates
          {report && <span className="ml-2 rounded-full bg-brand-50 px-2 py-1 text-sm text-brand-700">{report.pairs.length}</span>}
        </h2>
        {report && <button disabled={busy} className="font-semibold text-brand-700 underline" onClick={() => choose(ids.length ? [] : ['', ''])}>
          {ids.length ? 'Close comparison' : 'Compare any two listings'}
        </button>}
      </div>
      {!report && !error && <p>Checking the directory…</p>}
      {report && !report.pairs.length && <p className="mt-1 text-muted">No suggested matches across {listings.length} listings.</p>}
      {report?.pairs.map(p => (
        <div key={p.first + '/' + p.second} className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3">
          <div><strong>{listings.find(c => c.id === p.first)?.name} · {listings.find(c => c.id === p.second)?.name}</strong>
            <p className="text-muted">{p.reasons.join(' · ')}</p>
          </div>
          <button disabled={busy} className="rounded-lg bg-navy-800 px-4 py-2 font-semibold text-white" onClick={() => choose([p.first,p.second])}>Review pair</button>
        </div>
      ))}
      {report && !!ids.length && <fieldset disabled={busy} className="mt-4 min-w-0 border-t border-slate-200 pt-4">
        <legend className="pr-2 font-semibold">Choose the listing to keep</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {ids.map((id,i) => {
            const c = pair[i];
            return <div key={i} className={`min-w-0 rounded-lg border p-3 ${id && id === keep ? 'border-brand-600 bg-brand-50' : 'border-slate-200'}`}>
              <select aria-label={`Listing ${i+1}`} className="w-full rounded border bg-white p-2" value={id}
                onChange={e => choose(ids.map((v,j) => i === j ? e.target.value : v))}>
                <option value="">Select a company</option>
                {listings.map(x => <option key={x.id} value={x.id} disabled={ids[1-i] === x.id}>{x.name} · {x.city} · {x.id}</option>)}
              </select>
              {c && <div className="mt-3 space-y-1 break-words">
                <a href={`/contractors/${encodeURIComponent(id)}`} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-700 underline">{c.name} ↗</a>
                <p>{c.verified ? 'Verified' : 'Unverified'} · {c.category} · {c.rating == null ? 'No rating' : `${c.rating} ★ (${c.reviewCount ?? 0} reviews)`}</p>
                <p>{c.address || c.city}</p>
                <p>{c.phone || 'No phone'} · {c.email || 'No email'}</p>
                <p>{c.website || 'No website'}</p>
                <p>{c.facebookUrl} {c.instagramUrl}</p>
                <details><summary className="cursor-pointer text-brand-700">More details</summary>
                  <p>{c.description}</p><p>{c.services.join(', ')}</p>
                  <p>{c.ownershipType} · {c.insuranceVerified ? 'Insurance verified' : 'Insurance unverified'}</p>
                </details>
                <label className="flex cursor-pointer items-center gap-2 pt-2 font-bold">
                  <input type="radio" name="keepListing" value={id} checked={keep === id} onChange={() => setKeep(id)} />
                  Keep this profile
                </label>
              </div>}
            </div>;
          })}
        </div>
        {ready && <>
          <p className="mt-4 text-muted">The selected profile keeps its verification, ownership and conflicting details. Missing contact details are filled in. Services, locations and reviews move over. Rating totals are never added together.</p>
          {selected && other && <p className="mt-3 break-all rounded-lg bg-amber-50 p-3 font-medium text-amber-950">Permanent redirect<br/>/contractors/{other.id} → /contractors/{selected.id}</p>}
          <div className="mt-4 flex flex-wrap gap-3">
            <button className="rounded-lg bg-brand-700 px-4 py-2 font-semibold text-white disabled:opacity-50" disabled={!selected} onClick={() => decide('merge')}>Merge and redirect</button>
            <button className="rounded-lg border px-4 py-2 font-semibold" onClick={() => decide('distinct')}>Keep separate</button>
          </div>
        </>}
      </fieldset>}
      {error && !undoId && <p role="alert" className="mt-3 font-medium text-red-800">{error}</p>}
    </section>
    {report && <section aria-labelledby="history-title" className="mb-6 rounded-xl border border-slate-200 bg-white p-5 text-sm shadow-sm">
      <h2 id="history-title" className="text-lg font-bold">Merge history</h2>
      {!report.history.length && <p className="mt-1 text-muted">No listings have been merged.</p>}
      <div className="max-h-[32rem] overflow-auto">
        {report.history.map(h => (
          <article key={h.id} className="mt-3 border-t border-slate-200 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-muted">{new Date(h.merged_at).toLocaleString()}</p>
              {h.undone_at
                ? <span className="rounded bg-green-50 px-2 py-1 font-semibold text-green-800">Restored {new Date(h.undone_at).toLocaleString()}</span>
                : <button className="rounded-lg border border-brand-600 px-3 py-2 font-semibold text-brand-700 disabled:opacity-50"
                    disabled={busy || !!h.blocked || undoId === h.id}
                    onClick={() => {setUndoId(h.id); setError('');}}>Undo merge</button>}
            </div>
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              {[[h.old_id,h.retired_name,'Retired'],[h.kept_id,h.kept_name,'Kept']].map(([id,name,label]) => (
                <div key={id} className="min-w-0">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted">{label} at merge</p>
                  <p className="font-semibold">{name}</p>
                  <a className="break-all text-brand-700 underline" href={'/contractors/'+encodeURIComponent(id)} target="_blank" rel="noopener noreferrer">/contractors/{id}</a>
                </div>
              ))}
            </div>
            {h.blocked && <p className="mt-2 text-amber-900">{h.blocked}</p>}
            {undoId === h.id && <div className="mt-3 rounded-lg bg-amber-50 p-3 text-amber-950">
              <p className="font-bold">Restore both listings and remove this redirect?</p>
              <p className="mt-1">Each original URL will open its own profile. Later edits to the kept listing stay in place.</p>
              <p className="mt-1">{h.review_count} directory reviews and {h.location_count} service locations will move back to the retired listing.</p>
              {error && <p role="alert" className="my-2 font-medium text-red-800">{error}</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                <button className="rounded-lg bg-navy-800 px-4 py-2 font-semibold text-white" disabled={busy}
                  onClick={() => submit({action:'undo',id:h.id})}>{busy ? 'Restoring…' : 'Restore both listings'}</button>
                <button className="rounded-lg border border-slate-400 px-4 py-2" disabled={busy}
                  onClick={() => {setUndoId('');setError('');}}>Cancel</button>
              </div>
            </div>}
          </article>
        ))}
      </div>
    </section>}
    </>
  );
}
