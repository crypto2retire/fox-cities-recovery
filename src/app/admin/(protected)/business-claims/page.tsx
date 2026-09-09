'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { BusinessClaim, BusinessClaimChallenge, BusinessClaimEvidence, BusinessClaimStatus } from '@/lib/types';

export function claimQueueLabel(status: BusinessClaimStatus): string {
  const labels: Record<BusinessClaimStatus, string> = {
    pending_research: 'Awaiting research', researching: 'Research in progress',
    challenge_pending: 'Waiting for contact verification', needs_review: 'Administrator review needed',
    failed: 'Research or delivery failed', verified: 'Verified', rejected: 'Rejected',
  };
  return labels[status];
}

type ClaimDetail = {
  claim: BusinessClaim;
  conflicts: string[];
  citations: { url: string; title: string }[];
  evidence: BusinessClaimEvidence[];
  challenges: Omit<BusinessClaimChallenge, 'providerReference'>[];
  audit: { id: string; actorType: string; eventType: string; createdAt: string;
    safeDetails: Record<string, string | number | boolean> }[];
};
type ListingContext = { id: string; name: string; city: string; address: string };
type Action = 'research' | 'approve' | 'reject' | 'redact';
const button = 'rounded-lg border px-4 py-2 text-sm font-semibold hover:bg-gray-100 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-blue-600';

function SourceLink({ url, title }: { url: string; title: string }) {
  let safeUrl: string | null = null;
  try {
    const parsed = new URL(url);
    if (['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password) safeUrl = parsed.href;
  } catch { /* Invalid source addresses are text, never navigation targets. */ }
  return safeUrl ? <a href={safeUrl} target="_blank" rel="noopener noreferrer" className="text-blue-700 underline break-all">{title || 'Source'} — {safeUrl}</a>
    : <span>Source link unavailable</span>;
}

function Timestamp({ value }: { value: string | null }) {
  if (!value || Number.isNaN(Date.parse(value))) return <span>Not recorded</span>;
  return <time dateTime={value}>{new Date(value).toLocaleString()}</time>;
}

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...options, cache: 'no-store' });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401) throw new Error('Your administrator session has expired. Sign in again.');
    // Task 7 returns controlled error messages, never raw provider responses.
    throw new Error(typeof body?.error === 'string' ? body.error : 'The request failed. Refresh and try again.');
  }
  if (!body || typeof body !== 'object') throw new Error('The server returned an incomplete response. Refresh and try again.');
  return body as T;
}

export default function BusinessClaimsPage() {
  const [claims, setClaims] = useState<BusinessClaim[]>([]);
  const [detail, setDetail] = useState<ClaimDetail | null>(null);
  const [listing, setListing] = useState<ListingContext | null>(null);
  const [filter, setFilter] = useState('all');
  const [lookupId, setLookupId] = useState('');
  const [note, setNote] = useState('');
  const [redactionConfirmed, setRedactionConfirmed] = useState(false);
  const [busy, setBusy] = useState('Loading claims…');
  const [queueLoaded, setQueueLoaded] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const lock = useRef(false);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    const initial = new AbortController();
    controller.current = initial;
    lock.current = true;
    request<{ claims: BusinessClaim[] }>('/api/admin/business-claims', { signal: initial.signal })
      .then((result) => {
        if (!Array.isArray(result.claims)) throw new Error('The claim queue response was incomplete.');
        if (!initial.signal.aborted) { setClaims(result.claims); setQueueLoaded(true); }
      })
      .catch((cause) => { if (!initial.signal.aborted) setError(cause instanceof Error ? cause.message : 'Unable to load claims.'); })
      .finally(() => { if (!initial.signal.aborted) { setBusy(''); lock.current = false; } });
    return () => controller.current?.abort();
  }, []);

  async function loadQueue(signal: AbortSignal) {
    const result = await request<{ claims: BusinessClaim[] }>('/api/admin/business-claims', { signal });
    if (!Array.isArray(result.claims)) throw new Error('The claim queue response was incomplete.');
    setClaims(result.claims);
    setQueueLoaded(true);
  }

  async function loadDetail(id: string, signal: AbortSignal) {
    const result = await request<ClaimDetail>(`/api/admin/business-claims/${encodeURIComponent(id)}`, { signal });
    if (!result.claim?.id || !Array.isArray(result.evidence) || !Array.isArray(result.challenges) ||
      !Array.isArray(result.audit) || !Array.isArray(result.conflicts) || !Array.isArray(result.citations)) {
      throw new Error('The claim detail response was incomplete.');
    }
    setDetail(result);
    setLookupId(result.claim.id);
    setListing(null);
    // Listing context is supplementary; the account ID and listing ID remain visible if it is unavailable.
    try {
      const context = await request<ListingContext>(`/api/contractors/${encodeURIComponent(result.claim.contractorId)}`, { signal });
      if (context.id === result.claim.contractorId && typeof context.name === 'string') setListing(context);
    } catch { /* Render explicit unavailable context below. */ }
    return result;
  }

  async function run(label: string, work: (signal: AbortSignal) => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setBusy(label); setError(''); setMessage('');
    try { await work(current.signal); }
    catch (cause) {
      if (!current.signal.aborted) setError(cause instanceof Error ? cause.message : 'Unable to complete this request.');
    } finally {
      if (!current.signal.aborted) { setBusy(''); lock.current = false; }
    }
  }

  function openClaim(id: string) {
    void run('Loading claim…', async (signal) => {
      setDetail(null); setListing(null); setNote(''); setRedactionConfirmed(false);
      await loadDetail(id.trim(), signal);
    });
  }

  function mutate(action: Action) {
    if (!detail) return;
    if (action !== 'research' && (!note.trim() || note.trim().length > 500)) {
      setError('Enter a decision note of 1–500 characters.'); return;
    }
    if (action === 'redact' && !redactionConfirmed) return;
    const id = detail.claim.id;
    void run(action === 'research' ? 'Research is running…' : 'Saving decision…', async (signal) => {
      let mutationError: unknown;
      try {
        await request(`/api/admin/business-claims/${encodeURIComponent(id)}${action === 'research' ? '/research' : ''}`, {
          method: action === 'research' ? 'POST' : 'PATCH', signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(action === 'research' ? {} : { action, note: note.trim() }),
        });
      } catch (cause) { mutationError = cause; }
      // A failed request can still have persisted a review state. Never leave old action controls enabled.
      setDetail(null); setListing(null);
      try {
        const refreshed = await loadDetail(id, signal);
        await loadQueue(signal);
        if (mutationError) throw mutationError;
        setNote(''); setRedactionConfirmed(false);
        setMessage(action === 'redact'
          ? 'Private verification material was redacted. Any activated ownership link remains.'
          : `Server status: ${claimQueueLabel(refreshed.claim.status)}.`);
      } catch (refreshError) {
        setDetail(null); setListing(null);
        if (mutationError) throw mutationError;
        throw new Error(`The request finished, but the latest record could not be loaded. Refresh before taking another action. ${refreshError instanceof Error ? refreshError.message : ''}`);
      }
    });
  }

  const terminal = detail?.claim.status === 'verified' || detail?.claim.status === 'rejected';
  const canResearch = detail && ['pending_research', 'needs_review', 'failed'].includes(detail.claim.status);
  const displayedClaims = claims.filter((claim) => filter === 'all' || claim.status === filter);

  return <main className="max-w-6xl mx-auto px-4 py-8">
    <Link href="/admin" className="text-blue-700 underline">← Admin dashboard</Link>
    <h1 className="text-3xl font-extrabold mt-4">Ownership Claims</h1>
    <p className="text-gray-600 mt-2">Review public business contact evidence and account control. Verification does not establish legal beneficial ownership.</p>
    <div role="status" aria-live="polite" className="my-4">{busy || message}</div>
    {error && <div role="alert" className="rounded-lg bg-red-50 border border-red-200 p-4 mb-4">{error} <Link href="/admin/login" className="underline">Administrator sign-in</Link></div>}
    <div className="flex flex-wrap items-end gap-4 mb-5">
      <div><label htmlFor="claim-filter" className="block font-semibold text-sm mb-1">Active queue status</label>
        <select id="claim-filter" value={filter} onChange={(event) => setFilter(event.target.value)} className="border rounded-lg p-2">
          <option value="all">All active claims</option>
          {(['needs_review', 'failed', 'challenge_pending', 'pending_research', 'researching'] as const).map((status) => <option key={status} value={status}>{claimQueueLabel(status)}</option>)}
        </select>
      </div>
      <button className={button} disabled={!!busy} onClick={() => void run('Refreshing claims…', async (signal) => {
        const selectedId = detail?.claim.id;
        setQueueLoaded(false); setDetail(null); setListing(null);
        await loadQueue(signal);
        if (selectedId) await loadDetail(selectedId, signal);
      })}>Refresh queue and selected claim</button>
    </div>
    <form onSubmit={(event) => { event.preventDefault(); if (lookupId.trim()) openClaim(lookupId); }} className="mb-6">
      <label htmlFor="claim-id" className="block font-semibold text-sm mb-1">Open a claim by ID, including verified or rejected records</label>
      <div className="flex flex-wrap gap-2"><input id="claim-id" required maxLength={128} value={lookupId} onChange={(event) => setLookupId(event.target.value)} className="border rounded-lg p-2 min-w-0 flex-1" />
        <button className={button} disabled={!!busy || !lookupId.trim()}>Open claim</button></div>
    </form>
    <div className="grid lg:grid-cols-[minmax(230px,1fr)_minmax(0,2fr)] gap-6 items-start">
      <section aria-label="Active claims" aria-busy={!!busy} className="rounded-xl border bg-white p-4">
        <h2 className="text-xl font-bold mb-3">Active claims</h2>
        {!queueLoaded ? <p>Queue unavailable until loading succeeds.</p> : displayedClaims.length === 0 ? <p>No active claims match this filter.</p> :
          <ul className="space-y-3">{displayedClaims.map((claim) => <li key={claim.id}>
            <button className={`${button} w-full text-left break-words ${detail?.claim.id === claim.id ? 'bg-blue-50 border-blue-400' : ''}`} disabled={!!busy} onClick={() => openClaim(claim.id)} aria-pressed={detail?.claim.id === claim.id}>
              <span className="block">{claimQueueLabel(claim.status)}</span>
              <span className="block font-normal text-xs mt-1">Claim {claim.id}<br />Claimant account: {claim.accountId}<br />Listing: {claim.contractorId}<br />Confidence: {claim.aiConfidence ?? 'Not assessed'}<br />Updated: <Timestamp value={claim.updatedAt} /></span>
            </button>
          </li>)}</ul>}
      </section>
      <section aria-label="Claim review" aria-busy={!!busy} className="rounded-xl border bg-white p-5 min-w-0 break-words space-y-6">
        {!detail ? <p>Select a claim to inspect its evidence and recorded decisions.</p> : <>
          <div><h2 className="text-xl font-bold">{listing?.name ?? 'Claim review'}</h2>
            <p className="font-semibold mt-1">{claimQueueLabel(detail.claim.status)}</p>
            <dl className="text-sm space-y-2 mt-3">
              <div><dt className="font-semibold">Claim ID</dt><dd>{detail.claim.id}</dd></div>
              <div><dt className="font-semibold">Claimant account ID</dt><dd>{detail.claim.accountId}</dd></div>
              <div><dt className="font-semibold">Requested listing</dt><dd><Link href={`/contractors/${encodeURIComponent(detail.claim.contractorId)}`} className="underline text-blue-700">{listing?.name ?? detail.claim.contractorId}</Link> ({detail.claim.contractorId})<br />{listing ? [listing.city, listing.address].filter(Boolean).join(' · ') : 'Additional listing context unavailable.'}</dd></div>
            </dl>
          </div>
          <div><h3 className="font-bold">Research</h3><p>Confidence: {detail.claim.aiConfidence ?? 'Not assessed'} · Model: {detail.claim.aiModel ?? 'Not recorded'}</p>
            <p className="mt-2 whitespace-pre-wrap">{detail.claim.aiSummary ?? 'No research summary retained.'}</p>
            <dl className="grid sm:grid-cols-2 gap-3 text-sm mt-3">{([
              ['Created', detail.claim.createdAt], ['Updated', detail.claim.updatedAt],
              ['Research started', detail.claim.researchStartedAt], ['Research completed', detail.claim.researchCompletedAt],
              ['Verified', detail.claim.verifiedAt], ['Rejected', detail.claim.rejectedAt],
            ] as const).map(([label, value]) => <div key={label}><dt className="font-semibold">{label}</dt><dd><Timestamp value={value} /></dd></div>)}</dl>
          </div>
          <div><h3 className="font-bold">Conflicts</h3>{detail.conflicts.length ? <ul className="list-disc pl-5">{detail.conflicts.map((text, index) => <li key={index}>{text}</li>)}</ul> : <p>No conflicts recorded.</p>}</div>
          <div><h3 className="font-bold">Questions for review</h3>{detail.claim.aiQuestions.length ? <ul className="list-disc pl-5">{detail.claim.aiQuestions.map((text, index) => <li key={index}>{text}</li>)}</ul> : <p>No questions recorded.</p>}</div>
          <div><h3 className="font-bold">Cited sources</h3>{detail.citations.length ? <ul className="space-y-2">{detail.citations.map((citation, index) => <li key={index}><SourceLink url={citation.url} title={citation.title} /></li>)}</ul> : <p>No citations retained.</p>}</div>
          <div><h3 className="font-bold mb-2">Evidence and destinations</h3>{detail.evidence.length ? <ul className="space-y-3">{detail.evidence.map((evidence) => <li className="border rounded-lg p-3 text-sm" key={evidence.id}>
            <SourceLink url={evidence.sourceUrl} title={evidence.sourceTitle} />
            <p>Source type: {evidence.sourceType} · {evidence.isEligible ? 'Eligible' : 'Not eligible'}{detail.claim.selectedEvidenceId === evidence.id ? ' · Selected evidence' : ''}</p>
            <p>{evidence.eligibilityReason}</p><p>Destination: {evidence.contactMasked ?? 'No contact retained'} {evidence.contactType ? `(${evidence.contactType})` : ''}</p>
            <p>Observed: <Timestamp value={evidence.observedAt} /></p>
          </li>)}</ul> : <p>No evidence retained.</p>}</div>
          <div><h3 className="font-bold mb-2">Verification delivery</h3>{detail.challenges.length ? <ul className="space-y-3">{detail.challenges.map((challenge) => <li key={challenge.id} className="border rounded-lg p-3 text-sm">
            <p className="font-semibold">{challenge.channel.toUpperCase()} via {challenge.provider}: {challenge.status.replaceAll('_', ' ')}</p>
            <p>Destination: {detail.evidence.find((item) => item.id === challenge.evidenceId)?.contactMasked ?? 'No contact retained'}</p>
            <p>Attempts: {challenge.attemptCount}</p><p>Created: <Timestamp value={challenge.createdAt} /></p>
            <p>Sent: <Timestamp value={challenge.sentAt} /></p><p>Expires: <Timestamp value={challenge.expiresAt} /></p><p>Verified: <Timestamp value={challenge.verifiedAt} /></p>
          </li>)}</ul> : <p>No delivery attempts recorded.</p>}<p className="text-sm text-gray-600 mt-2">Sent records provider acceptance, not proof that the recipient received or entered a code.</p></div>
          <div><h3 className="font-bold">Recorded decision</h3><p>Actor: {detail.claim.decisionActor ?? 'Not recorded'} · Reviewer: {detail.claim.reviewedBy ?? 'Not recorded'}</p><p className="whitespace-pre-wrap">{detail.claim.decisionNote ?? 'No decision note recorded.'}</p></div>
          <div><h3 className="font-bold mb-2">Audit timeline</h3>{detail.audit.length ? <ol className="space-y-3 border-l pl-4">{detail.audit.map((event) => <li key={event.id} className="text-sm">
            <p className="font-semibold">{event.eventType.replaceAll('_', ' ')} · {event.actorType}</p><Timestamp value={event.createdAt} />
            <dl>{['status', 'action', 'channel', 'reason', 'noteProvided', 'evidenceCount', 'eligibleCount', 'attemptCount', 'count'].filter((key) => event.safeDetails[key] !== undefined).map((key) => <div key={key}><dt className="inline font-medium">{key}: </dt><dd className="inline">{String(event.safeDetails[key])}</dd></div>)}</dl>
          </li>)}</ol> : <p>No audit events recorded.</p>}</div>
          <div className="border-t pt-5"><h3 className="font-bold mb-2">Review actions</h3>
            {canResearch && <button type="button" disabled={!!busy} className={button} onClick={() => mutate('research')}>Rescan public sources</button>}
            <label htmlFor="decision-note" className="block font-semibold text-sm mt-4 mb-1">Decision note (required, 1–500 characters)</label>
            <textarea id="decision-note" maxLength={500} required rows={4} value={note} disabled={!!busy} onChange={(event) => setNote(event.target.value)} className="border rounded-lg p-3 w-full" aria-describedby="note-help" />
            <p id="note-help" className="text-sm text-gray-600">Explain the evidence supporting your decision. Do not enter verification codes, full destinations, or credentials. {terminal ? 'Redaction records that a note was supplied; its text is not retained.' : 'Approval and rejection notes are retained with decision records.'}</p>
            <div className="flex flex-wrap gap-3 mt-3">{!terminal ? <>
              <button type="button" className={button} disabled={!!busy || !note.trim()} onClick={() => mutate('approve')}>Approve and activate account</button>
              <button type="button" className={button} disabled={!!busy || !note.trim()} onClick={() => mutate('reject')}>Reject claim</button>
            </> : <div className="space-y-3">
              <p>Redaction removes private verification material. It does not unlink an activated account: the ownership link remains. Source origins, eligibility, decision notes, and security audit facts are retained.</p>
              <label className="flex gap-2 items-start"><input type="checkbox" checked={redactionConfirmed} disabled={!!busy} onChange={(event) => setRedactionConfirmed(event.target.checked)} className="mt-1" /><span>I have an authorized deletion request and understand that redaction cannot be undone and the ownership link remains.</span></label>
              <button type="button" className={button} disabled={!!busy || !note.trim() || !redactionConfirmed} onClick={() => mutate('redact')}>Redact private verification material</button>
            </div>}</div>
          </div>
        </>}
      </section>
    </div>
  </main>;
}
