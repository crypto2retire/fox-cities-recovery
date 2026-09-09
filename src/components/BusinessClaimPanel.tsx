"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { BusinessClaimStatus, ClaimantSafeClaim, Contractor } from "@/lib/types";

interface BusinessClaimPanelProps {
  account: { id: string; listingId: string | null; verificationStatus: "unverified" | "verified" };
}

const COPY: Record<BusinessClaimStatus, { title: string; message: string }> = {
  pending_research: { title: "Ready to research", message: "Start AI research to find an official public contact for this business." },
  researching: { title: "Research in progress", message: "AI research is checking public business sources. Refresh the status to see the result." },
  challenge_pending: { title: "Verify a business contact", message: "Choose an eligible public contact you control. We will send a verification code to that contact." },
  needs_review: { title: "Administrator review needed", message: "An administrator needs to review your claim before verification can continue. You can refresh the status for an update." },
  verified: { title: "Business listing verified", message: "Your account is now verified for this listing. Refresh your account to access incoming quote requests." },
  rejected: { title: "Claim rejected", message: "Your claim was not approved. This account has not been verified for the listing." },
  failed: { title: "Verification unavailable", message: "Verification could not be completed. An administrator must review or restart research. Refresh the status to check for an update." },
};

export function claimPanelState(claim: ClaimantSafeClaim | null) {
  const contacts = claim?.status === "challenge_pending" ? claim.evidence.filter((evidence) =>
    evidence.isEligible && evidence.contactMasked && (evidence.contactType === "email" || evidence.contactType === "phone")) : [];
  return {
    ...(claim ? COPY[claim.status] : { title: "Claim your business", message: "Find your business listing and confirm it is the one you want to claim." }),
    canSelectListing: claim === null,
    canResearch: claim?.status === "pending_research",
    canSendCode: contacts.length > 0,
    verified: claim?.status === "verified",
    contacts,
  };
}

export function canLoadAccountQuotes(account: {
  role: "consumer" | "business"; listingId: string | null; verificationStatus: "unverified" | "verified";
} | null) {
  return !!account && (account.role === "consumer" || (!!account.listingId && account.verificationStatus === "verified"));
}

type Listing = Pick<Contractor, "id" | "name" | "city" | "address">;
type SentChallenge = { id: string; status: "sent"; channel: "email" | "sms"; destinationMasked: string; expiresAt: string };
const disabledStyle = "disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700";

function requestError(status: number) {
  if (status === 401 || status === 403) return "Please reload your account and sign in with your business account to continue.";
  if (status === 429) return "Please wait before trying again. Verification requests are limited.";
  if (status === 409) return "This action is no longer available. Refresh the claim status before continuing.";
  return "Verification is temporarily unavailable. Please refresh the status or try again later.";
}

export function BusinessClaimPanel({ account }: BusinessClaimPanelProps) {
  const id = useId();
  const [claim, setClaim] = useState<ClaimantSafeClaim | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [listings, setListings] = useState<Listing[]>([]);
  const [searched, setSearched] = useState(false);
  const [selected, setSelected] = useState<Listing | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [evidenceId, setEvidenceId] = useState("");
  const [challenge, setChallenge] = useState<SentChallenge | null>(null);
  const [code, setCode] = useState("");
  // A synchronous lock also blocks a second click before React rerenders.
  const actionInFlight = useRef(false);
  const state = claimPanelState(claim);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/business-claims/current", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(requestError(response.status));
        const data = await response.json();
        if (!("claim" in data)) throw new Error(requestError(503));
        if (!controller.signal.aborted) { setClaim(data.claim); setLoaded(true); }
      })
      .catch(() => { if (!controller.signal.aborted) setError("Unable to load your claim. Refresh the status to try again."); });
    return () => controller.abort();
  }, [account.id]);

  async function refreshClaim() {
    const response = await fetch("/api/business-claims/current", { cache: "no-store" });
    if (!response.ok) throw new Error(requestError(response.status));
    const data = await response.json();
    if (!("claim" in data)) throw new Error(requestError(503));
    setClaim(data.claim);
    setLoaded(true);
    if (data.claim?.status !== "challenge_pending") { setChallenge(null); setCode(""); }
  }

  async function run(label: string, action: () => Promise<void>) {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setBusy(label);
    setError("");
    setNotice("");
    try { await action(); }
    catch { setError("Unable to complete this request. Refresh the status before trying again."); }
    finally { actionInFlight.current = false; setBusy(null); }
  }

  async function post(operation: "create" | "research" | "challenge" | "confirm", body: Record<string, string>) {
    const response = await fetch(operation === "create" ? "/api/business-claims" : `/api/business-claims/current/${operation}`, {
      method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if ("claim" in data) {
      setClaim(data.claim);
      if (data.claim?.status !== "challenge_pending") { setChallenge(null); setCode(""); }
    }
    if (!response.ok) {
      if (operation === "confirm" && [409, 429, 503].includes(response.status)) { setChallenge(null); setCode(""); }
      // Providers can persist review state before returning an error. Read it
      // back, but never display raw error bodies or assume mutation succeeded.
      try { await refreshClaim(); } catch { /* The controlled error below remains visible. */ }
      setError(operation === "confirm" && response.status === 400
        ? "That code was not accepted. Check the code and try again." : requestError(response.status));
      return null;
    }
    if (!("claim" in data)) throw new Error("Invalid claim response");
    return data;
  }

  return (
    <section aria-labelledby={`${id}-title`} aria-busy={!!busy} className="card mb-8 space-y-5">
      <div>
        <h2 id={`${id}-title`} className="font-bold text-xl">{loaded ? state.title : "Claim your business"}</h2>
        <p className="text-sm text-muted mt-2">{loaded ? state.message : error ? "Your claim status could not be loaded." : "Loading your claim status…"}</p>
        {claim && <p className="font-semibold mt-3 break-words">{claim.contractorName}</p>}
      </div>
      <div role="status" aria-live="polite" aria-atomic="true" className="text-sm text-muted">
        {busy || notice || (loaded ? state.title : "")}
      </div>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}

      {loaded && state.canSelectListing && (
        <>
          <form className="space-y-3" onSubmit={(event) => {
            event.preventDefault();
            if (!query.trim()) return;
            void run("Searching listings…", async () => {
              const response = await fetch("/api/contractors", { cache: "no-store" });
              if (!response.ok) throw new Error("Listing search unavailable");
              const data: unknown = await response.json();
              if (!Array.isArray(data)) throw new Error("Invalid listing response");
              const term = query.trim().toLocaleLowerCase();
              const matches = (data as Listing[]).filter((listing) =>
                `${listing.name} ${listing.city} ${listing.address}`.toLocaleLowerCase().includes(term));
              setListings(matches); setSearched(true); setSelected(null); setConfirmed(false);
              setNotice(matches.length ? `${matches.length} matching listings found.` : "No matching listings found. Try another business name or city.");
            });
          }}>
            <label htmlFor={`${id}-search`} className="block text-sm font-medium">Business name or city</label>
            <input id={`${id}-search`} type="search" className="input" value={query} required disabled={!!busy}
              onChange={(event) => setQuery(event.target.value)} />
            <button className={`btn-ghost-dark ${disabledStyle}`} disabled={!!busy || !query.trim()}>Search listings</button>
          </form>
          {searched && listings.length > 0 && (
            <fieldset disabled={!!busy} className="space-y-2">
              <legend className="font-semibold text-sm mb-2">Choose your listing</legend>
              <div className="max-h-72 overflow-y-auto space-y-2 p-1">
                {listings.map((listing) => (
                  <label key={listing.id} className="flex items-start gap-3 border rounded-xl p-3 cursor-pointer">
                    <input type="radio" name={`${id}-listing`} value={listing.id} checked={selected?.id === listing.id}
                      onChange={() => { setSelected(listing); setConfirmed(false); }} className="mt-1" />
                    <span><span className="block font-medium">{listing.name}</span><span className="block text-sm text-muted">{[listing.address, listing.city].filter(Boolean).join(" · ")}</span></span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {selected && (
            <form className="rounded-xl bg-brand-50 p-4 space-y-3" onSubmit={(event) => {
              event.preventDefault();
              if (!confirmed) return;
              void run("Submitting your claim…", async () => { await post("create", { contractorId: selected.id }); });
            }}>
              <h3 className="font-semibold">Confirm your listing</h3>
              <p className="text-sm">{selected.name} · {selected.city}</p>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" required checked={confirmed} disabled={!!busy} className="mt-1"
                  onChange={(event) => setConfirmed(event.target.checked)} />
                <span>I confirm this is the business listing I want to claim and I am authorized to represent it.</span>
              </label>
              <p className="text-sm text-muted">Verification requires research and proof of control of a public business contact, or administrator approval.</p>
              <button disabled={!!busy || !confirmed} className={`btn-primary ${disabledStyle}`}>Submit claim</button>
            </form>
          )}
        </>
      )}

      {loaded && state.canResearch && <button disabled={!!busy} className={`btn-primary ${disabledStyle}`}
        onClick={() => void run("Researching public business sources…", async () => { await post("research", {}); })}>Start AI research</button>}

      {loaded && claim?.status === "challenge_pending" && (
        <div className="space-y-4">
          {!state.canSendCode ? <p className="text-sm text-muted">No eligible contact is available. Refresh the status to check for an administrator update.</p> : (
            <form className="space-y-3" onSubmit={(event) => {
              event.preventDefault();
              if (!state.contacts.some((contact) => contact.id === evidenceId)) return;
              void run("Sending verification code…", async () => {
                const data = await post("challenge", { evidenceId });
                if (data?.claim?.status === "challenge_pending" && data.challenge?.status === "sent") {
                  setChallenge(data.challenge); setCode("");
                  setNotice("Verification code sent. Enter the code below. Any earlier code is no longer valid.");
                }
              });
            }}>
              <fieldset disabled={!!busy} className="space-y-2">
                <legend className="font-semibold text-sm mb-2">Where should we send your code?</legend>
                {state.contacts.map((contact) => (
                  <label key={contact.id} className="flex gap-3 items-center border rounded-xl p-3 text-sm">
                    <input type="radio" name={`${id}-contact`} required value={contact.id} checked={evidenceId === contact.id}
                      onChange={() => setEvidenceId(contact.id)} />
                    <span>{contact.contactType === "email" ? "Email" : "Text message"}: <span className="break-all">{contact.contactMasked}</span></span>
                  </label>
                ))}
              </fieldset>
              <p className="text-sm text-muted">Email codes are delivered by Resend; text message codes by Telnyx. Verification does not enroll you in marketing.</p>
              <button disabled={!!busy || !state.contacts.some((contact) => contact.id === evidenceId)} className={`btn-primary ${disabledStyle}`}>
                {challenge ? "Send a new code" : "Send verification code"}
              </button>
            </form>
          )}
          {challenge && (
            <form className="border-t pt-4 space-y-3" onSubmit={(event) => {
              event.preventDefault();
              if (!/^\d{4,10}$/.test(code)) return;
              void run("Checking verification code…", async () => { await post("confirm", { challengeId: challenge.id, code }); });
            }}>
              <p className="text-sm">Code sent to <span className="break-all">{challenge.destinationMasked}</span>. Use the latest code; expired codes cannot be used.</p>
              <label htmlFor={`${id}-code`} className="block text-sm font-medium">Verification code</label>
              <input id={`${id}-code`} className="input max-w-xs" value={code} onChange={(event) => setCode(event.target.value)}
                type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{4,10}" minLength={4} maxLength={10} required disabled={!!busy} />
              <div><button disabled={!!busy || !/^\d{4,10}$/.test(code)} className={`btn-primary ${disabledStyle}`}>Verify code</button></div>
            </form>
          )}
        </div>
      )}

      {state.verified ? <button className={`btn-primary ${disabledStyle}`} onClick={() => window.location.reload()}>Refresh account</button> : (
        <button className={`btn-ghost-dark ${disabledStyle}`} disabled={!!busy || (!loaded && !error)} onClick={() => void run("Refreshing claim status…", async () => {
          await refreshClaim(); setNotice("Claim status refreshed.");
        })}>Refresh status</button>
      )}
    </section>
  );
}
