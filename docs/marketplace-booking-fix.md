# Marketplace online booking

## Required result

Online scheduling must reserve a real appointment and create a booked job in the
hired business's Hub. Carry customer name, email, phone, service address, request
description, selected items, and all saved photos. Store the Hub job ID and
confirmation reference before displaying Scheduled.

## Implementation

1. Keep business-to-Hub routing in server-managed configuration. Use the existing
   Hub config, availability, and tracked booking APIs.
2. Persist address/intake details and bounded authenticated photo uploads on the
   quote. Expose photos through narrowly scoped signed links accepted by the Hub.
3. Persist a booking request UUID, frozen destination/payload, and delivery lease
   before calling the Hub. Only a validated confirmation advances the quote.
   Unknown results remain pending and retries replay the original request.
4. Replace the status-only action with a booking form for the customer or verified
   hired business. Show real available times and preserve entered information.
5. Verify authorization, carried data/photos, slot conflicts, response loss,
   concurrent submissions, configuration changes, and rejection of forged photos.

## Boundaries

No payments, unsolicited messages, automatic provider selection, or live test
bookings. This changes the marketplace and the Hub photo allowlist in isolated
checkouts; it does not change WSIC. Deployment requires both services' explicit
configuration and staging verification.

## Configuration and rollout

Apply marketplace migration 0017 using `npm run db:migrate`. Set
`BUSINESS_HUB_ORIGIN` to the Hub HTTPS origin and `BUSINESS_HUB_COMPANIES` to a
server-managed JSON object mapping verified marketplace contractor IDs to their
correct Hub company site slugs. Unmapped businesses cannot schedule online.
Set `MARKETPLACE_PUBLIC_ORIGIN` to the marketplace HTTPS origin and
`MARKETPLACE_PHOTO_SIGNING_KEY` to a stable random secret of at least 32 characters.
On the Hub, set `MARKETPLACE_PHOTO_ORIGIN` to that exact marketplace origin.
Deploy the Hub photo allowlist before enabling marketplace booking.

Photos are decoded, metadata-stripped JPEGs stored in PostgreSQL, bounded to 12
per request and 100 MB per customer. Signed bearer links remain valid while the
photo and signing key exist. Treat the key as durable configuration: rotating it
invalidates old links. The Hub stores photo references with the job and copies
downloadable images into customer/job documents after the booking commits when
the tenant customer portal and `CUSTOMER_DOCUMENT_ENCRYPTION_KEY` are configured.
The job retains its original signed photo links even if the document copy fails.

Legacy status-only scheduled requests are not automatically converted into Hub
appointments. Confirm their actual appointment with the business before repair.
The marketplace receipt records the initial booking; subsequent Hub cancellation
or rescheduling synchronization is outside this change.

## Verification

`node --import tsx --test scripts/test-booking-policy.ts scripts/test-hub-rejections.ts`
runs policy and transport tests. `DATABASE_URL` must point to a disposable local
database named with an `_test` suffix before running
`node --import tsx scripts/test-quote-booking.ts`; apply migrations first.
This integration test uses actual PostgreSQL and a controlled Hub transport.
The Hub companion `script/verify-marketplace-booking-pg.ts` exercises the real
booking HTTP route against its separately migrated disposable isolation database.
