/**
 * CLI wrapper for src/lib/jobs/syncPlayoffs.ts. Run with
 * `npm run sync:playoffs`. Cheap (a few hundred small calls), so the
 * GitHub Actions cron can run it often during Weeks 15-17.
 */
import { writeSync } from "fs";
import { prisma } from "../src/lib/db";
import { runSyncPlayoffs } from "../src/lib/jobs/syncPlayoffs";

const WATCHDOG_MS = 20 * 60 * 1000;
const watchdog = setTimeout(() => {
  writeSync(2, `[sync-playoffs] WATCHDOG: still running after ${WATCHDOG_MS}ms, forcing exit\n`);
  process.exit(1);
}, WATCHDOG_MS);

runSyncPlayoffs()
  .then((r) => writeSync(1, `[sync-playoffs] done: ${r.written} playoff entries written\n`))
  .catch((err) => {
    writeSync(2, `[sync-playoffs] ERROR: ${err?.stack ?? err}\n`);
    process.exitCode = 1;
  })
  .finally(() => {
    clearTimeout(watchdog);
    return prisma.$disconnect();
  });
