/**
 * Re-pulls SBS's FINAL scores for finished weeks and corrects our stored
 * snapshots. Run with `npm run sync:finalize` (weeks 1-14) or pick weeks:
 * `FINAL_WEEKS=12,14 npm run sync:finalize`.
 *
 * Why (found 2026-12-16): sync-standings only ever writes the CURRENT
 * gameweek, so once SBS rolled to Week 15 nothing went back for Week 14's
 * last games and stat corrections. A sample of 790 teams had 291 whose
 * stored Week 14 season total was 1-24 points short of SBS's final, and the
 * Week 12 and Week 14 weekly-prize top 5 on /winnings didn't match SBS.
 *
 * Same pod walk as sync-standings (one /api/standings call per pod per
 * week), but the writes are one bulk upsert per 500 rows instead of two
 * row-by-row upserts per team, so a week takes minutes instead of ~50.
 * Updates never move a snapshot's capturedAt (the site uses it to find a
 * team's latest week); a missing snapshot is created with the Tuesday
 * after that week as its capturedAt. Safe to re-run.
 */
import { writeSync } from "fs";
import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../src/lib/db";
import { DRAFT_ID_RANGES, getCurrentGameweek, getFullStandings, SbsStandingsRow } from "../src/lib/sbsApi";

function log(msg: string) {
  writeSync(1, `${msg}\n`);
}

async function withRetry<T>(fn: () => Promise<T>, label: string, maxAttempts = 6): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      if (attempt >= maxAttempts) throw err;
      await new Promise((r) => setTimeout(r, (err?.rateLimited ? 1500 : 800) * attempt));
    }
  }
}

function parseWeeks(value: string | undefined): number[] {
  const out = new Set<number>();
  for (const part of (value?.trim() || "1-14").split(",")) {
    const [a, b] = part.split("-").map((x) => Number(x.trim()));
    if (!Number.isFinite(a)) continue;
    for (let w = a; w <= (Number.isFinite(b) ? b : a); w++) out.add(w);
  }
  return [...out].filter((w) => w >= 1 && w <= 18).sort((x, y) => x - y);
}

// Tuesday after Week 1's Monday night game, per NFL season (noon UTC).
const WEEK1_TUESDAY: Record<number, string> = { 2025: "2025-09-09", 2026: "2026-09-15" };

async function main() {
  const season = await prisma.season.findFirst({ where: { isActive: true } });
  if (!season) throw new Error("No active season found.");
  const seasonSlug = season.slug;
  const current = await getCurrentGameweek(); // e.g. "2026REG-15"
  const year = Number(current.slice(0, 4));
  const currentWeek = Number(current.match(/(\d+)$/)?.[1] ?? 0);
  const weeks = parseWeeks(process.env.FINAL_WEEKS ?? process.argv[2]).filter((w) => w < currentWeek);
  log(`[finalize] season ${seasonSlug}, SBS is on ${current}; finalizing weeks ${weeks.join(", ")}`);

  const teams = await prisma.team.findMany({
    where: { seasonSlug, status: { not: "draft_pass" } },
    select: { cardId: true, ownerWallet: true, level: true, leagueName: true, leagueId: true },
  });
  const teamIds = new Set(teams.map((t) => t.cardId));
  const leagueNumber = (name: string) => name.match(/#(\d+)/)?.[1] ?? null;

  const draftIds: string[] = [];
  for (const { prefix, max } of DRAFT_ID_RANGES) {
    if (!prefix.startsWith(String(year))) continue;
    for (let n = 0; n <= max; n++) draftIds.push(`${prefix}${n}`);
  }

  for (const week of weeks) {
    const gameweek = `${year}REG-${String(week).padStart(2, "0")}`;
    const started = Date.now();
    const rows = new Map<string, SbsStandingsRow>();
    let next = 0;
    let failures = 0;
    await Promise.all(
      Array.from({ length: Number(process.env.FINALIZE_CONCURRENCY ?? 4) }, async () => {
        while (next < draftIds.length) {
          const draftId = draftIds[next++];
          try {
            for (const r of await withRetry(() => getFullStandings(gameweek, draftId), draftId)) rows.set(r.cardId, r);
          } catch (err) {
            failures++;
            log(`[finalize] ${gameweek} ${draftId} failed: ${String(err)}`);
          }
        }
      }),
    );

    // Map SBS ids onto our Team rows (Wheel/Promo picks come back as "special-*").
    const all = [...rows.values()];
    const realIds = new Set(all.filter((r) => teamIds.has(r.cardId)).map((r) => r.cardId));
    const claimed = new Set<string>();
    const resolved: { cardId: string; row: SbsStandingsRow }[] = [];
    let unmatched = 0;
    for (const r of all) {
      if (teamIds.has(r.cardId)) {
        resolved.push({ cardId: r.cardId, row: r });
        continue;
      }
      const num = leagueNumber(r.leagueName);
      let m = teams.filter((t) => t.leagueId === r.leagueId && t.ownerWallet === r.ownerWallet && !realIds.has(t.cardId) && !claimed.has(t.cardId));
      if (m.length !== 1) {
        m = teams.filter(
          (t) =>
            t.ownerWallet === r.ownerWallet &&
            t.level === r.level &&
            !realIds.has(t.cardId) &&
            !claimed.has(t.cardId) &&
            (t.leagueName === r.leagueName || (num != null && leagueNumber(t.leagueName) === num)),
        );
      }
      if (m.length === 1) {
        claimed.add(m[0].cardId);
        resolved.push({ cardId: m[0].cardId, row: r });
      } else unmatched++;
    }

    // What's changing, for the log.
    const existing = new Map(
      (
        await prisma.scoreSnapshot.findMany({
          where: { seasonSlug, gameweek },
          select: { teamCardId: true, weeklyScore: true, seasonScore: true },
        })
      ).map((s) => [s.teamCardId, s]),
    );
    let changed = 0;
    let added = 0;
    const deltas: { cardId: string; week: number; season: number }[] = [];
    for (const { cardId, row } of resolved) {
      const old = existing.get(cardId);
      if (!old) {
        added++;
        continue;
      }
      const dw = row.weeklyScore - old.weeklyScore;
      const ds = row.seasonScore - old.seasonScore;
      if (Math.abs(dw) > 0.005 || Math.abs(ds) > 0.005) {
        changed++;
        deltas.push({ cardId, week: dw, season: ds });
      }
    }

    const tuesday = WEEK1_TUESDAY[year];
    const capturedAt = tuesday ? new Date(Date.parse(`${tuesday}T12:00:00Z`) + (week - 1) * 7 * 86400000) : new Date();
    for (let i = 0; i < resolved.length; i += 500) {
      const values = resolved.slice(i, i + 500).map(
        ({ cardId, row }) =>
          Prisma.sql`(${randomUUID()}, ${seasonSlug}, ${cardId}, ${gameweek}, ${row.rank}, ${row.weeklyScore}, ${row.seasonScore}, ${capturedAt})`,
      );
      await prisma.$executeRaw`
        INSERT INTO "ScoreSnapshot" ("id", "seasonSlug", "teamCardId", "gameweek", "rank", "weeklyScore", "seasonScore", "capturedAt")
        VALUES ${Prisma.join(values)}
        ON CONFLICT ("seasonSlug", "teamCardId", "gameweek") DO UPDATE
          SET "rank" = EXCLUDED."rank", "weeklyScore" = EXCLUDED."weeklyScore", "seasonScore" = EXCLUDED."seasonScore"`;
    }

    deltas.sort((a, b) => Math.abs(b.week) - Math.abs(a.week));
    const secs = Math.round((Date.now() - started) / 1000);
    log(
      `[finalize] ${gameweek}: ${all.length} SBS teams, wrote ${resolved.length} (${changed} corrected, ${added} new, ` +
        `${unmatched} unmatched, ${failures} pod errors) in ${secs}s`,
    );
    if (deltas.length) {
      log(`[finalize]   biggest weekly corrections: ${deltas.slice(0, 5).map((d) => `#${d.cardId} ${d.week > 0 ? "+" : ""}${d.week.toFixed(2)}`).join(", ")}`);
    }
  }
}

main()
  .catch((err) => {
    writeSync(2, `[finalize] ERROR: ${err?.stack ?? err}\n`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
