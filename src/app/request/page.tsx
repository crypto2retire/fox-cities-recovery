"use client";

import { useEffect, useState, Suspense } from "react";
import { useSearchParams, useRouter } from "next/navigation";

interface Contractor {
  id: string;
  name: string;
  category: string;
  city: string;
}

const CATEGORY_OPTIONS = [
  { value: "roofing", label: "Roof Repair / Replacement" },
  { value: "tree-removal", label: "Tree Removal / Cleanup" },
  { value: "debris-removal", label: "Debris Removal" },
  { value: "water-damage", label: "Water Damage Restoration" },
  { value: "structural-repair", label: "Structural Repair" },
  { value: "general-contractor", label: "General Contracting / Rebuild" },
  { value: "electrician", label: "Electrical" },
  { value: "plumber", label: "Plumbing" },
  { value: "hvac", label: "HVAC" },
  { value: "windows-doors", label: "Windows & Doors" },
  { value: "siding-gutters", label: "Siding & Gutters" },
  { value: "home-builder", label: "New Home Build" },
  { value: "other", label: "Other" },
];

function RequestForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const preselected = searchParams.get("contractor");

  const [contractors, setContractors] = useState<Contractor[]>([]);
  const [service, setService] = useState("");
  const [description, setDescription] = useState("");
  const [selected, setSelected] = useState<string[]>(preselected ? [preselected] : []);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [jobDetails, setJobDetails] = useState({ address:'', city:'', state:'', zip:'' });
  const [photos, setPhotos] = useState<File[]>([]);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/contractors")
      .then((r) => r.json())
      .then((d) => {
        setContractors(Array.isArray(d) ? d : []);
        setLoading(false);
      });
  }, []);

  const toggle = (id: string) => {
    setSelected((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 3) return prev; // 3-quote cap
      return [...prev, id];
    });
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!service) return setError("Choose the type of service you need.");
    if (selected.length === 0) return setError("Select up to 3 businesses to quote your job.");
    setBusy(true);
    setError(null);

    try {
    let quoteId = savedId;
    if (!quoteId) {
    const res = await fetch("/api/quotes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        service,
        description,
        businessIds: selected,
        consumerName: name || null,
        consumerEmail: email || null,
        consumerPhone: phone || null,
        consumerHandle: name || "Local resident",
        jobDetails,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Failed to submit. Sign in before trying again.");
    }
    quoteId = data.id; setSavedId(quoteId);
    }
    for (const photo of photos) {
      const body = new FormData(); body.append('photo', photo);
      const uploaded = await fetch(`/api/quotes/${quoteId}/photos`, {method:'POST',body});
      const result = await uploaded.json();
      if (!uploaded.ok) throw new Error(result.error || 'Your request is saved, but a photo could not be uploaded. Retry or choose another photo.');
    }
    router.push(`/account/quotes/${quoteId}`);
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not submit the request. Please try again.'); }
    finally { setBusy(false); }
  };

  if (loading) return <div className="max-w-2xl mx-auto px-4 py-16 text-center text-muted">Loading…</div>;

  return (
    <div className="max-w-2xl mx-auto px-4 py-10">
      <p className="kicker mb-3">Get quotes</p>
      <h1 className="text-2xl sm:text-3xl font-extrabold mb-2">Request Quotes</h1>
      <p className="text-muted text-sm mb-8">
        Tell us what you need and pick up to <strong className="text-ink">3 local businesses</strong>. They&apos;ll respond in-app —
        your contact info stays private until you choose to share it.
      </p>

      <form onSubmit={submit} className="space-y-5">
        <fieldset disabled={busy || !!savedId} className="space-y-5">
        <div className="card !p-5 space-y-4">
          <div>
            <label className="block text-sm font-semibold mb-1.5">What do you need help with? *</label>
            <select value={service} onChange={(e) => setService(e.target.value)} className="select" style={{ fontSize: '16px' }}>
              <option value="">Select a service…</option>
              {CATEGORY_OPTIONS.map((c) => <option key={c.value} value={c.label}>{c.label}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-sm font-semibold mb-1.5">Describe the job</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              maxLength={2000}
              placeholder="e.g. Roof damage from the tornado, shingles missing over the garage, ~1,200 sq ft"
              className="w-full rounded-xl border border-gray-300 px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 resize-y"
            />
          </div>
        </div>

        <div className="card !p-5">
          <label className="block text-sm font-semibold mb-2">
            Choose up to 3 businesses <span className="text-muted font-normal">({selected.length}/3 selected)</span>
          </label>
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {contractors.map((c) => (
              <label key={c.id} className={`flex items-center gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                selected.includes(c.id) ? "border-brand-400 bg-brand-50" : "border-gray-200 hover:bg-surface"
              }`}>
                <input
                  type="checkbox"
                  checked={selected.includes(c.id)}
                  onChange={() => toggle(c.id)}
                  disabled={!selected.includes(c.id) && selected.length >= 3}
                  className="w-4 h-4 rounded border-gray-300 text-brand-600 focus:ring-brand-500"
                />
                <div>
                  <p className="text-sm font-medium">{c.name}</p>
                  <p className="text-xs text-muted capitalize">{c.category.replace(/-/g, " ")} · {c.city}</p>
                </div>
              </label>
            ))}
          </div>
          {selected.length >= 3 && <p className="text-xs text-amber-600 mt-2">You&apos;ve reached the 3-quote cap — this keeps quotes competitive and fair.</p>}
        </div>

        <div className="card !p-5 space-y-4">
          <p className="text-sm font-semibold">Your contact info (kept private until you choose to share it)</p>
          <div className="grid sm:grid-cols-2 gap-3">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" className="input" />
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" className="input" />
            <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Phone (optional)" className="input" />
          </div>
        </div>

        <div className="card !p-5 space-y-3">
          <p className="text-sm font-semibold">Service address (optional until booking)</p>
          {(['address','city','state','zip'] as const).map(key => <label key={key} className="block text-sm">
            {{address:'Street address',city:'City',state:'State',zip:'ZIP code'}[key]}
            <input value={jobDetails[key]} maxLength={key==='address'?500:120} className="input mt-1"
              onChange={event=>setJobDetails(current=>({...current,[key]:event.target.value}))} />
          </label>)}
        </div>
        </fieldset>
        <div className="card !p-5 space-y-2">
          <label htmlFor="job-photos" className="block text-sm font-semibold">Job photos (optional)</label>
          <p className="text-sm text-muted">Up to 12 JPEG, PNG, or WebP photos, 5 MB each. Shared with businesses when you release your details and included with your appointment.</p>
          <input id="job-photos" type="file" multiple accept="image/jpeg,image/png,image/webp" disabled={busy}
            onChange={event=>{ const files=Array.from(event.target.files ?? []); if(files.length>12 || files.some(file=>file.size>5*1024*1024)) {setError('Choose up to 12 photos, no larger than 5 MB each.'); event.target.value='';setPhotos([]);} else {setPhotos(files);setError(null);} }} />
          {photos.length>0 && <p className="text-sm">{photos.length} photos selected</p>}
        </div>
        {savedId && <p className="text-sm">Your request is saved. Retry uploads here, or <a className="underline" href={`/account/quotes/${savedId}`}>open your saved request</a>.</p>}
        {error && <p role="alert" className="text-red-600 text-sm bg-red-50 border border-red-200 rounded-xl p-3">{error}</p>}
        <button type="submit" disabled={busy} className="btn-primary w-full text-base">
          {busy ? "Submitting…" : "Request Quotes"}
        </button>
      </form>
    </div>
  );
}

export default function RequestPage() {
  return (
    <Suspense fallback={<div className="max-w-2xl mx-auto px-4 py-16 text-center text-muted">Loading…</div>}>
      <RequestForm />
    </Suspense>
  );
}
