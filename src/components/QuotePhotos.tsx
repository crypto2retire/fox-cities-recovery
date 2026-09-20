"use client";
import { useEffect, useRef, useState } from 'react';

interface Photo { id: string; filename: string; url: string }
export function QuotePhotos({ quoteId, canUpload }: { quoteId: string; canUpload: boolean }) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true;
    fetch('/api/quotes/' + quoteId + '/photos', { cache: 'no-store' })
      .then(async response => { const data = await response.json(); if (!response.ok) throw new Error(data.error); return data; })
      .then(data => { if (active) setPhotos(data.photos); })
      .catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [quoteId]);
  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true); setError('');
    try {
      for (const file of Array.from(files)) {
        const form = new FormData(); form.append('photo', file);
        const response = await fetch('/api/quotes/' + quoteId + '/photos', { method: 'POST', body: form });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Photo upload failed. Please retry.');
        setPhotos(data.photos);
      }
      if (input.current) input.current.value = '';
    } catch (error) { setError(error instanceof Error ? error.message : 'Photo upload failed. Please retry.'); }
    finally { setBusy(false); }
  }
  return <section className="card !p-5 mb-4" aria-label="Job photos">
    <h2 className="font-semibold mb-2">Job photos</h2>
    <p className="text-sm text-muted mb-3">Saved photos will be included with the appointment and the business&apos;s job.</p>
    {photos.length > 0 && <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 mb-3">
      {photos.map(photo => <a key={photo.id} href={photo.url} target="_blank" rel="noreferrer" className="block">
        {/* Signed private photos must not pass through an image optimizer/cache. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={photo.url} alt={photo.filename} referrerPolicy="no-referrer" className="w-full h-24 object-cover rounded-lg" />
      </a>)}
    </div>}
    {canUpload && <label className="text-sm block">
      Add photos (up to 12; JPG, PNG, or WebP; 5 MB each)
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={busy}
        onChange={event => void upload(event.target.files)} className="block mt-2 w-full text-sm" />
    </label>}
    {busy && <p role="status" className="text-sm mt-2">Saving photos…</p>}
    {error && <p role="alert" className="text-sm text-red-700 mt-2">{error}</p>}
  </section>;
}
