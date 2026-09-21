import { scopeDescription } from "./specialty-scope-description";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { query, withTransaction } from "./db";
import { lockedIntake } from "./specialty-intakes";
import {
  SpecialtyError,
  object,
  type EstimateSnapshot,
} from "./specialty-contract";
import { findEligibleProviders } from "./provider-coverage";
import { trustedOrigin } from "./hub-booking";
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export function providerIds(raw: unknown): string[] {
  if (
    !Array.isArray(raw) ||
    raw.length < 1 ||
    raw.length > 3 ||
    raw.some((s) => typeof s !== "string" || s.length > 200) ||
    new Set(raw).size !== raw.length
  )
    throw new SpecialtyError(422, "Choose one to three companies");
  return raw;
}
export async function createHandoff(
  id: string,
  secret: string,
  revision: number,
  ids: string[],
) {
  ids = providerIds(ids);
  const code = randomBytes(32).toString("hex");
  await withTransaction(async (c) => {
    const intake = await lockedIntake(c, id, secret);
    if (intake.current_revision !== revision || intake.quote_id)
      throw new SpecialtyError(409, "Your draft changed");
    const eligible = await findEligibleProviders(intake.zip);
    if (ids.some((id) => !eligible.some((p) => p.id === id)))
      throw new SpecialtyError(
        409,
        "Company availability changed. Review your selection.",
      );
    await c.query(
      "INSERT INTO specialty_handoffs(id,intake_id,revision,code_hash,provider_ids,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes')",
      [randomUUID(), id, revision, hash(code), JSON.stringify(ids)],
    );
  });
  return {
    action:
      trustedOrigin(process.env.MARKETPLACE_PUBLIC_ORIGIN) + "/intake/continue",
    code,
  };
}
export async function stageHandoff(code: string) {
  if (!/^[a-f0-9]{64}$/.test(code))
    throw new SpecialtyError(
      410,
      "This transfer has expired. Return to your saved estimate.",
    );
  const pending = randomBytes(32).toString("hex");
  const rows = await query(
    "UPDATE specialty_handoffs SET pending_hash=$2,staged_at=now(),expires_at=now()+interval '24 hours' WHERE code_hash=$1 AND staged_at IS NULL AND expires_at>now() RETURNING id",
    [hash(code), hash(pending)],
  );
  if (!rows.length)
    throw new SpecialtyError(
      410,
      "This transfer has expired. Return to your saved estimate.",
    );
  return pending;
}
export async function pendingIntake(pending: string) {
  if (!/^[a-f0-9]{64}$/.test(pending))
    throw new SpecialtyError(404, "No pending request");
  const rows = await query<{
    snapshot: EstimateSnapshot;
    provider_ids: string[];
    account_id: string | null;
  }>(
    `SELECT r.snapshot,h.provider_ids,h.account_id FROM specialty_handoffs h JOIN specialty_intakes i ON i.id=h.intake_id JOIN specialty_intake_revisions r ON r.intake_id=i.id AND r.revision=h.revision WHERE h.pending_hash=$1 AND h.expires_at>now() AND (i.expires_at>now() OR i.quote_id IS NOT NULL)`,
    [hash(pending)],
  );
  if (!rows[0])
    throw new SpecialtyError(410, "Return to your saved estimate to continue");
  const providers = await query<{ id: string; name: string }>(
    "SELECT id,name FROM contractors WHERE id=ANY($1::text[])",
    [rows[0].provider_ids],
  );
  return { ...rows[0], providers };
}
export async function confirmHandoff(
  accountId: string,
  pending: string,
  raw: unknown,
) {
  const input = object(raw, [
    "revision",
    "providerIds",
    "contact",
    "consentVersion",
  ]);
  const ids = providerIds(input.providerIds);
  if (input.consentVersion !== "share-v1")
    throw new SpecialtyError(400, "Confirm who receives your request");
  const contact = object(input.contact, [
    "name",
    "email",
    "phone",
    "address",
    "city",
    "state",
  ]);
  for (const k of ["name", "email", "phone", "address", "city", "state"])
    if (typeof contact[k] !== "string" || String(contact[k]).length > 500)
      throw new SpecialtyError(422, "Invalid contact details");
  if (
    !String(contact.name).trim() ||
    !/^\S+@\S+\.\S+$/.test(String(contact.email))
  )
    throw new SpecialtyError(422, "Enter your name and email");
  const pendingData = await pendingIntake(pending);
  return withTransaction(async (c) => {
    const intake = (
      await c.query("SELECT * FROM specialty_intakes WHERE id=$1 FOR UPDATE", [
        pendingData.snapshot.intakeId,
      ])
    ).rows[0];
    const h = (
      await c.query(
        "SELECT * FROM specialty_handoffs WHERE pending_hash=$1 AND expires_at>now() FOR UPDATE",
        [hash(pending)],
      )
    ).rows[0];
    const account = (
      await c.query("SELECT role FROM accounts WHERE id=$1", [accountId])
    ).rows[0];
    if (!account || account.role !== "consumer")
      throw new SpecialtyError(
        403,
        "Use a customer account to share a request",
      );
    if (!h || !intake) throw new SpecialtyError(410, "Transfer expired");
    if (intake.consumer_id && intake.consumer_id !== accountId)
      throw new SpecialtyError(403, "This request belongs to another account");
    if (h.account_id && h.account_id !== accountId)
      throw new SpecialtyError(403, "This transfer belongs to another account");
    if (intake.quote_id) return { quoteId: intake.quote_id };
    if (
      intake.expires_at <= new Date() ||
      h.revision !== input.revision ||
      intake.current_revision !== h.revision
    )
      throw new SpecialtyError(
        409,
        "Your draft changed. Return to the estimate.",
      );
    if (
      JSON.stringify([...ids].sort()) !==
      JSON.stringify([...h.provider_ids].sort())
    )
      throw new SpecialtyError(409, "Selected companies changed");
    const eligible = await findEligibleProviders(intake.zip);
    if (ids.some((id) => !eligible.some((p) => p.id === id)))
      throw new SpecialtyError(409, "Company availability changed");
    const estimate =
      (
        await c.query(
          "SELECT result FROM specialty_intake_estimates WHERE intake_id=$1 AND revision=$2 AND state='complete'",
          [intake.id, h.revision],
        )
      ).rows[0]?.result ?? pendingData.snapshot;
    const quoteId = "q_" + randomUUID();
    await c.query(
      `INSERT INTO quote_requests(id,consumer_id,consumer_handle,service,description,status,consumer_name,consumer_email,consumer_phone,released_to,job_details) VALUES($1,$2,$3,'Junk removal',$4,'requested',$5,$6,$7,$8,$9)`,
      [
        quoteId,
        accountId,
        "Customer",
        scopeDescription(estimate.scope),
        contact.name,
        contact.email,
        contact.phone,
        JSON.stringify(ids),
        JSON.stringify({
          address: contact.address,
          city: contact.city,
          state: contact.state,
          zip: intake.zip,
        }),
      ],
    );
    for (const id of ids)
      await c.query(
        "INSERT INTO quote_request_businesses(quote_request_id,contractor_id) VALUES($1,$2)",
        [quoteId, id],
      );
    await c.query(
      `INSERT INTO quote_photos(id,quote_request_id,filename,mime_type,bytes,content_hash) SELECT id,$2,filename,'image/jpeg',bytes,content_hash FROM specialty_intake_photos WHERE intake_id=$1`,
      [intake.id, quoteId],
    );
    await c.query(
      "UPDATE specialty_intakes SET consumer_id=$2,quote_id=$3 WHERE id=$1",
      [intake.id, accountId, quoteId],
    );
    await c.query(
      "UPDATE specialty_handoffs SET account_id=$2,quote_id=$3,consent_version='share-v1',confirmed_at=now() WHERE id=$1",
      [h.id, accountId, quoteId],
    );
    return { quoteId };
  });
}
