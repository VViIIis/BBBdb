import { prisma } from "@/lib/db";

/** One lineup spot as SBS reports it, e.g. { pos: "WR", player: "DAL WR1", score: 12.4 }. */
export interface LineupSpot {
  pos: string;
  player: string;
  score: number;
}

export const ROUND_LABEL: Record<number, string> = {
  1: "Week 15 · Round 1",
  2: "Week 16 · Round 2",
  3: "Week 17 · Finals",
};

/** "2026REG-15" -> 15 */
export function weekOf(gameweek: string): number | null {
  const m = gameweek.match(/REG-(\d+)$/);
  return m ? Number(m[1]) : null;
}

/** "DAL WR1" -> { team: "DAL", slot: "WR1" } */
export function splitPlayer(player: string): { team: string; slot: string } {
  const [team, slot] = player.trim().split(/\s+/);
  return { team: team ?? player, slot: slot ?? "" };
}

// SBS and ESPN agree on every abbreviation except Washington.
const SBS_TO_ESPN: Record<string, string> = { WAS: "WSH" };
export const espnTeam = (sbsTeam: string) => SBS_TO_ESPN[sbsTeam] ?? sbsTeam;

/**
 * Which lineup spots count toward a best-ball score: 1 QB, 2 RB, 2 WR, 1 TE,
 * 1 FLEX (RB/WR/TE) and 1 DST, the highest scorers at each (SBS's starting
 * lineup, per sbsfantasy.com/faq). Returns the indexes of the counted spots.
 */
export function countedSpots(lineup: LineupSpot[]): Set<number> {
  const byPos = new Map<string, number[]>();
  lineup.forEach((l, i) => {
    const arr = byPos.get(l.pos) ?? [];
    arr.push(i);
    byPos.set(l.pos, arr);
  });
  for (const arr of byPos.values()) arr.sort((a, b) => lineup[b].score - lineup[a].score);
  const take = (pos: string, n: number) => (byPos.get(pos) ?? []).slice(0, n);
  const counted = new Set<number>([...take("QB", 1), ...take("RB", 2), ...take("WR", 2), ...take("TE", 1), ...take("DST", 1)]);
  const flex = [...(byPos.get("RB") ?? []).slice(2, 3), ...(byPos.get("WR") ?? []).slice(2, 3), ...(byPos.get("TE") ?? []).slice(1, 2)]
    .sort((a, b) => lineup[b].score - lineup[a].score)[0];
  if (flex != null) counted.add(flex);
  return counted;
}

/** The rounds SBS has published so far for a season, newest last. */
export async function getPlayoffRounds(seasonSlug: string) {
  const rows = await prisma.playoffEntry.groupBy({
    by: ["round", "gameweek", "started"],
    where: { seasonSlug },
    _count: { _all: true },
    _max: { pod: true },
  });
  return rows
    .map((r) => ({ round: r.round, gameweek: r.gameweek, started: r.started, teams: r._count._all, pods: r._max.pod ?? 0 }))
    .sort((a, b) => a.round - b.round);
}
