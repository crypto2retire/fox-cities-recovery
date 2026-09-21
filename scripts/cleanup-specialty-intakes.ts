import { cleanupIntakes } from "../src/lib/specialty-intakes";
import { getPool } from "../src/lib/db";
cleanupIntakes()
  .then((n) => console.log(`Expired ${n} anonymous drafts`))
  .catch(() => {
    console.error("Draft cleanup failed");
    process.exitCode = 1;
  })
  .finally(() => getPool().end());
