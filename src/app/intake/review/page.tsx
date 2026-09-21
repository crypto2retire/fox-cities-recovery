"use client";
import { useState, useEffect } from "react";
import type { EstimateSnapshot } from "@/lib/specialty-contract";
export default function IntakeReview() {
  const [draft, setDraft] = useState<{
    snapshot: EstimateSnapshot;
    provider_ids: string[];
    providers: { id: string; name: string }[];
  } | null>(null);
  const [account, setAccount] = useState<{
    name: string;
    email: string;
  } | null>(null);
  const [contact, setContact] = useState({
    name: "",
    email: "",
    phone: "",
    address: "",
    city: "",
    state: "",
  });
  const [consent, setConsent] = useState(false);
  const [status, setStatus] = useState("Loading your saved request…");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    Promise.all([
      fetch("/api/intake/confirm").then(async (r) => {
        if (r.status === 401) {
          location.assign("/account?continue=intake");
          throw Error("Sign in to continue");
        }
        if (!r.ok) throw Error((await r.json()).error);
        return r.json();
      }),
      fetch("/api/auth/account").then((r) => r.json()),
    ])
      .then(([d, a]) => {
        setDraft(d);
        setAccount(a.account);
        setContact((c) => ({
          ...c,
          name: a.account.name,
          email: a.account.email,
        }));
        setStatus("");
      })
      .catch((e) => setStatus(e.message));
  }, []);
  async function share() {
    if (!draft) return;
    setBusy(true);
    try {
      const r = await fetch("/api/intake/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revision: draft.snapshot.revision,
          providerIds: draft.provider_ids,
          contact,
          consentVersion: consent ? "share-v1" : "",
        }),
      });
      const result = await r.json();
      if (!r.ok) throw Error(result.error);
      location.assign("/account/quotes/" + result.quoteId);
    } catch (e) {
      setStatus(
        e instanceof Error ? e.message : "Your request could not be confirmed",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="max-w-2xl mx-auto p-6 space-y-6">
      <h1 className="text-3xl font-bold">Review your junk removal request</h1>
      {account && (
        <p>
          Signed in as {account.name} ({account.email}).{" "}
          <a className="underline" href="/account">
            Manage account
          </a>
        </p>
      )}
      {draft && (
        <>
          <p>
            Your items, photos and ZIP {draft.snapshot.zip} came with you from
            JunkRemoval.net.
          </p>
          <p>{draft.snapshot.scope.description}</p>
          <ul>
            {draft.snapshot.scope.selections.map((i) => (
              <li key={i.itemId}>
                {i.quantity} × {i.itemId}
              </li>
            ))}
            {draft.snapshot.scope.unlisted.map((i, n) => (
              <li key={n}>
                {i.quantity} × {i.label} — requires review
              </li>
            ))}
          </ul>
          <p>{draft.snapshot.photoIds.length} saved photos will be included.</p>
          <div className="flex gap-3 flex-wrap">
            {draft.snapshot.photoIds.map((id) => (
              <img
                key={id}
                src={`/api/intake/photo?id=${id}`}
                alt="Your saved removal photo"
                width={140}
                height={110}
                className="object-cover rounded"
              />
            ))}
          </div>
          <p>
            Selected companies: {draft.providers.map((p) => p.name).join(", ")}.
            An unclaimed business can access the request only after verifying
            its account.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              share();
            }}
            className="space-y-4"
          >
            {(Object.keys(contact) as (keyof typeof contact)[]).map((k) => (
              <label key={k} className="block capitalize">
                {k}
                <input
                  className="block border rounded p-2 w-full"
                  value={contact[k]}
                  required={k === "name" || k === "email"}
                  type={
                    k === "email" ? "email" : k === "phone" ? "tel" : "text"
                  }
                  onChange={(e) =>
                    setContact({ ...contact, [k]: e.target.value })
                  }
                />
              </label>
            ))}
            <label className="flex gap-3">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                required
              />
              Share my contact details, items and photos with the selected
              companies.
            </label>
            <button className="btn-primary" disabled={busy || !consent}>
              {busy ? "Saving request…" : "Share my request"}
            </button>
          </form>
        </>
      )}
      <p role="status">{status}</p>
    </main>
  );
}
