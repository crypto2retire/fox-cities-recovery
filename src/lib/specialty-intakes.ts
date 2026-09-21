import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { query, withTransaction } from "./db";
import {
  SpecialtyError,
  parseScope,
  emptyScope,
  uuid,
  type EstimateSnapshot,
} from "./specialty-contract";
import { normalizePhoto } from "./specialty-photos";

function hashValid(hash: string) {
  if (!/^[a-f0-9]{64}$/.test(hash))
    throw new SpecialtyError(404, "Draft not found");
}
export async function lockedIntake(c: PoolClient, id: string, hash: string) {
  uuid(id);
  hashValid(hash);
  const row = (
    await c.query(
      "SELECT * FROM specialty_intakes WHERE id=$1 AND secret_hash=$2 AND (expires_at>now() OR quote_id IS NOT NULL) FOR UPDATE",
      [id, hash],
    )
  ).rows[0];
  if (!row) throw new SpecialtyError(404, "Draft not found");
  return row;
}
async function snapshot(
  c: PoolClient,
  id: string,
  revision: number,
): Promise<EstimateSnapshot> {
  return (
    await c.query(
      "SELECT snapshot FROM specialty_intake_revisions WHERE intake_id=$1 AND revision=$2",
      [id, revision],
    )
  ).rows[0].snapshot;
}
function editable(row: Record<string, unknown>, revision: number) {
  if (row.quote_id)
    throw new SpecialtyError(409, "This request has already been shared");
  if (!Number.isInteger(revision) || row.current_revision !== revision)
    throw new SpecialtyError(
      409,
      "Your draft changed. Reload the saved version.",
    );
}
export async function createIntake(
  sourceSite: string,
  requestId: string,
  zip: string,
  secretHash: string,
  catalogRevision: string,
): Promise<EstimateSnapshot> {
  uuid(requestId);
  hashValid(secretHash);
  if (
    sourceSite !== "junkremoval.net" ||
    !/^\d{5}$/.test(zip) ||
    !catalogRevision ||
    catalogRevision.length > 100
  )
    throw new SpecialtyError(422, "Invalid draft");
  return withTransaction(async (c) => {
    const id = randomUUID();
    const inserted = await c.query(
      "INSERT INTO specialty_intakes(id,request_id,source_site,secret_hash,zip) VALUES($1,$2,$3,$4,$5) ON CONFLICT(source_site,request_id) DO NOTHING RETURNING id",
      [id, requestId, sourceSite, secretHash, zip],
    );
    if (!inserted.rowCount) {
      const r = (
        await c.query(
          "SELECT * FROM specialty_intakes WHERE request_id=$1 AND source_site=$2 FOR UPDATE",
          [requestId, sourceSite],
        )
      ).rows[0];
      if (
        r.secret_hash !== secretHash ||
        r.zip !== zip ||
        r.expires_at <= new Date()
      )
        throw new SpecialtyError(409, "Draft identity conflict");
      return snapshot(c, r.id, r.current_revision);
    }
    const result: EstimateSnapshot = {
      intakeId: id,
      revision: 1,
      sourceSite: "junkremoval.net",
      zip,
      catalogRevision,
      scope: emptyScope(),
      photoIds: [],
      volumeLowCy: null,
      volumeHighCy: null,
      price: { status: "unavailable", reason: "scope_review" },
    };
    await c.query(
      "INSERT INTO specialty_intake_revisions VALUES($1,1,$2,now())",
      [id, JSON.stringify(result)],
    );
    return result;
  });
}
export async function readIntake(
  id: string,
  hash: string,
): Promise<EstimateSnapshot> {
  return withTransaction(async (c) => {
    const row = await lockedIntake(c, id, hash);
    const complete = (
      await c.query(
        "SELECT result FROM specialty_intake_estimates WHERE intake_id=$1 AND revision=$2 AND state='complete'",
        [id, row.current_revision],
      )
    ).rows[0];
    return complete?.result ?? snapshot(c, id, row.current_revision);
  });
}
async function writeRevision(
  c: PoolClient,
  old: EstimateSnapshot,
  patch: Partial<EstimateSnapshot>,
) {
  const next: EstimateSnapshot = {
    ...old,
    ...patch,
    revision: old.revision + 1,
    price: { status: "unavailable", reason: "scope_review" },
    volumeLowCy: null,
    volumeHighCy: null,
  };
  await c.query(
    "INSERT INTO specialty_intake_revisions(intake_id,revision,snapshot) VALUES($1,$2,$3)",
    [old.intakeId, next.revision, JSON.stringify(next)],
  );
  await c.query(
    "UPDATE specialty_intakes SET current_revision=$2,zip=$3 WHERE id=$1",
    [old.intakeId, next.revision, next.zip],
  );
  return next;
}
export async function updateIntake(
  id: string,
  hash: string,
  revision: number,
  rawScope: unknown,
  zip?: string,
) {
  const scope = parseScope(rawScope);
  if (zip !== undefined && !/^\d{5}$/.test(zip))
    throw new SpecialtyError(422, "Enter a five-digit ZIP");
  return withTransaction(async (c) => {
    const row = await lockedIntake(c, id, hash);
    editable(row, revision);
    const old = await snapshot(c, id, revision);
    return writeRevision(c, old, { scope, zip: zip ?? old.zip });
  });
}
export async function saveIntakePhoto(
  id: string,
  hash: string,
  revision: number,
  file: File,
) {
  await readIntake(id, hash); // Ownership before decoding potentially expensive bytes.
  const bytes = await normalizePhoto(file);
  const digest = createHash("sha256").update(bytes).digest("hex");
  return withTransaction(async (c) => {
    const row = await lockedIntake(c, id, hash);
    editable(row, revision);
    const old = await snapshot(c, id, revision);
    if (
      (
        await c.query(
          "SELECT 1 FROM specialty_intake_photos WHERE intake_id=$1 AND content_hash=$2",
          [id, digest],
        )
      ).rowCount
    )
      return old;
    const used = (
      await c.query(
        "SELECT count(*)::int AS count,coalesce(sum(octet_length(bytes)),0)::int AS size FROM specialty_intake_photos WHERE intake_id=$1",
        [id],
      )
    ).rows[0];
    if (used.count >= 12 || used.size + bytes.length > 20 * 1024 * 1024)
      throw new SpecialtyError(413, "Use up to 12 photos and 20 MB total");
    const photoId = randomUUID();
    await c.query(
      "INSERT INTO specialty_intake_photos(id,intake_id,filename,bytes,content_hash) VALUES($1,$2,$3,$4,$5)",
      [
        photoId,
        id,
        file.name.replace(/[^a-zA-Z0-9 ._-]/g, "").slice(0, 150) || "Job photo",
        bytes,
        digest,
      ],
    );
    return writeRevision(c, old, { photoIds: [...old.photoIds, photoId] });
  });
}
export async function readIntakePhoto(
  id: string,
  hash: string,
  photoId: string,
) {
  uuid(photoId);
  return withTransaction(async (c) => {
    await lockedIntake(c, id, hash);
    const row = (
      await c.query(
        "SELECT bytes FROM specialty_intake_photos WHERE id=$1 AND intake_id=$2",
        [photoId, id],
      )
    ).rows[0];
    if (!row) throw new SpecialtyError(404, "Photo not found");
    return { bytes: row.bytes as Buffer, mime: "image/jpeg" };
  });
}
export async function cleanupIntakes() {
  return withTransaction(async (c) => {
    const rows = (
      await c.query(
        "SELECT id FROM specialty_intakes WHERE expires_at<=now() AND quote_id IS NULL FOR UPDATE SKIP LOCKED",
      )
    ).rows;
    for (const row of rows)
      await c.query(
        "DELETE FROM specialty_intakes WHERE id=$1 AND quote_id IS NULL",
        [row.id],
      );
    await c.query("DELETE FROM specialty_quotas WHERE day<current_date-8");
    return rows.length;
  });
}
export async function takeQuota(bucket: string, limit: number) {
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new SpecialtyError(503, "Intake budgets are not configured");
  const rows = await query(
    `INSERT INTO specialty_quotas(bucket,uses) VALUES($1,1) ON CONFLICT(bucket,day) DO UPDATE SET uses=specialty_quotas.uses+1 WHERE specialty_quotas.uses<$2 RETURNING uses`,
    [bucket, limit],
  );
  if (!rows.length)
    throw new SpecialtyError(429, "Daily limit reached. Try again tomorrow.");
}
