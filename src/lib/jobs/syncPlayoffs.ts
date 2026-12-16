import { writeSync } from "fs";
import { prisma } from "@/lib/db";
import { getPlayoffPod, SbsPlayoffPod } from "@/lib/sbsApi";

function log(msg: string) {
  writeSync(1, `${msg}\n`);
}

async function withRetry<T>(fn: () => Promise<T>, label: string, maxAttempts = 5): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      if (attempt >= maxAttempts) throw err;
      const wait = (err?.rateLimited ? 1500 : 800) * attempt;
      log(`[sync-playoffs] ${label} failed (${String(err)}), retry ${attempt}/${maxAttempts - 1} in ${wait}ms`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

const ROUNDS = [1, 2, 3];
const CHUNK = 6;

/**
 * Mirrors SBS's playoff pods into PlayoffEntry (see schema.prisma).
 *
 * BBB IV's playoffs, as sbsfantasy.com runs them (checked live 2026-12-16):
 * the top 2 of every regular-season pod by weeks 1-14 points, plus a few
 * wildcards, are seeded 1..2730 and snaked into 273 ten-team pods for
 * Week 15 (round 1). The top 2 of each move to Week 16 (round 2), then the
 * Week 17 finals. Jackpot/JackHOF pod winners and Founder raffle winners
 * skip straight to the finals, so they never appear in rounds 1-2.
 *
 * Every run re-reads every round SBS has published, so a round's final
 * scores (stat corrections included) keep landing after its week ends. A
 * round is replaced wholesale, and only when every pod in it was fetched
 * cleanly, so a failed run never leaves a half-written round.
 */
export async function runSyncPlayoffs() {
  const season = await prisma.season.findFirst({ where: { isActive: true } });
  if (!season) throw new Error("No active season found.");
  const seasonSlug = season.slug;
  const syncLogRow = await prisma.syncLog.create({ data: { source: "sbs-playoffs" } });

  try {
    // For mapping SBS's entry ids onto our Team rows.
    const teams = await prisma.team.findMany({
      where: { seasonSlug, status: { not: "draft_pass" } },
      select: { cardId: true, ownerWallet: true, level: true, leagueName: true },
    });
    const teamIds = new Set(teams.map((t) => t.cardId));
    const leagueNumber = (name: string) => name.match(/#(\d+)/)?.[1] ?? null;
    function resolveCard(row: SbsPlayoffPod["rows"][number]): string | null {
      for (const id of [row.token, row.cardId]) if (id && teamIds.has(id)) return id;
      // Wheel/Promo picks: same owner, level and league number as our row.
      const num = leagueNumber(row.leagueName);
      const matches = teams.filter(
        (t) =>
          t.ownerWallet === row.owner &&
          t.level === row.level &&
          (t.leagueName === row.leagueName || (num != null && leagueNumber(t.leagueName) === num)),
      );
      return matches.length === 1 ? matches[0].cardId : null;
    }

    const summary: { round: number; pods: number; teams: number; unmatched: number }[] = [];
    let written = 0;
    for (const round of ROUNDS) {
      const pods: SbsPlayoffPod[] = [];
      let failed = false;
      for (let start = 1; ; start += CHUNK) {
        const batch = await Promise.all(
          Array.from({ length: CHUNK }, (_, i) =>
            withRetry(() => getPlayoffPod(round, start + i), `round ${round} pod ${start + i}`).catch((err) => {
              log(`[sync-playoffs] round ${round} pod ${start + i} gave up: ${String(err)}`);
              failed = true;
              return null;
            }),
          ),
        );
        const hits = batch.filter((p): p is SbsPlayoffPod => !!p && p.rows.length > 0);
        pods.push(...hits);
        if (hits.length === 0) break;
      }
      if (pods.length === 0) {
        log(`[sync-playoffs] round ${round}: not published yet`);
        continue;
      }
      if (failed) {
        log(`[sync-playoffs] round ${round}: some pods failed to load, keeping the previous copy of this round`);
        continue;
      }

      let unmatched = 0;
      const data = pods.flatMap((p) =>
        p.rows.map((r) => {
          const teamCardId = resolveCard(r);
          if (!teamCardId) unmatched++;
          return {
            seasonSlug,
            round,
            pod: p.pod,
            gameweek: p.gameweek,
            started: p.started,
            advanceCount: p.advance,
            sbsCardId: r.cardId,
            teamCardId,
            ownerWallet: r.owner,
            leagueName: r.leagueName,
            level: r.level,
            seed: r.seed,
            via: r.via,
            regularSeasonPoints: r.regularSeasonPoints,
            score: r.score,
            rank: r.rank,
            advancing: r.advancing,
            lineup: r.lineup,
          };
        }),
      );
      await prisma.$transaction([
        prisma.playoffEntry.deleteMany({ where: { seasonSlug, round } }),
        prisma.playoffEntry.createMany({ data, skipDuplicates: true }),
      ]);
      written += data.length;
      summary.push({ round, pods: pods.length, teams: data.length, unmatched });
      log(`[sync-playoffs] round ${round} (${pods[0].gameweek}): ${pods.length} pods, ${data.length} teams, ${unmatched} not matched to a BBBdb team`);
    }

    await prisma.syncLog.update({
      where: { id: syncLogRow.id },
      data: { finishedAt: new Date(), recordCount: written, ok: true },
    });
    return { summary, written };
  } catch (err) {
    await prisma.syncLog.update({
      where: { id: syncLogRow.id },
      data: { finishedAt: new Date(), ok: false, errorText: String(err).slice(0, 2000) },
    });
    throw err;
  }
}
