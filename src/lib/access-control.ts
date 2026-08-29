import type { AccountRole } from './types';

export interface AccountActor {
  accountId: string;
  role: AccountRole;
  listingId: string | null;
  verificationStatus: 'verified' | 'unverified';
}

export interface QuoteAccessRecord {
  consumerId: string | null;
  businessIds: string[];
  hiredContractorId?: string | null;
  businessCompletedAt?: string | null;
}

export type QuoteActor =
  | { kind: 'consumer'; accountId: string; contractorId: null }
  | { kind: 'business'; accountId: string; contractorId: string };

/** Public sign-up never proves listing ownership, so it may never attach one. */
export function publicRegistrationListingId(
  role: AccountRole,
  requestedListingId: unknown,
): null {
  void role;
  void requestedListingId;
  return null;
}

/** Resolve a signed-in account to a participant in this quote request. */
export function quoteActor(account: AccountActor, quote: QuoteAccessRecord): QuoteActor | null {
  if (account.role === 'consumer' && quote.consumerId === account.accountId) {
    return { kind: 'consumer', accountId: account.accountId, contractorId: null };
  }

  if (
    account.role === 'business' &&
    account.verificationStatus === 'verified' &&
    account.listingId &&
    quote.businessIds.includes(account.listingId)
  ) {
    return { kind: 'business', accountId: account.accountId, contractorId: account.listingId };
  }

  return null;
}

export function canReleasePiiTo(quote: QuoteAccessRecord, contractorId: string): boolean {
  return quote.businessIds.includes(contractorId);
}

export function canSubmitVerifiedReview(
  account: AccountActor,
  quote: QuoteAccessRecord,
  contractorId: string,
): boolean {
  return (
    account.role === 'consumer' &&
    quote.consumerId === account.accountId &&
    quote.hiredContractorId === contractorId &&
    Boolean(quote.businessCompletedAt)
  );
}
