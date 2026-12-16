import Link from "@/components/Link";
import OwnerAvatar from "@/components/OwnerAvatar";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { resolveSeason } from "@/lib/seasons";
import { countedSpots, espnTeam, LineupSpot, ROUND_LABEL, splitPlayer, weekOf } from "@/lib/playoffs";

export const dynamic = "force-dynamic";

function shortWallet(wallet: string) {
  return `${wallet.slice(0, 6)}…${wallet.slice(-4)}`;
}

const kickoffFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
});

const VIA_LABEL: Record<string, string> = { "league-1st": "pod 1st", "league-2nd": "pod 2nd", wildcard: "wildcard" };

/**
 * One playoff pod as a "sweat board": the ten teams down the side, this
 * week's NFL games across the top in kickoff order, and in each cell the
 * team-positions that team has riding on that game. A team-position more
 * than one team in the pod owns (KC RB1 in six of ten lineups, say) scores
 * the same for all of them, so it can't separate anyone: those are drawn
 * as outlines. The filled ones are a team's real edge in this pod.
 */
export default async function PlayoffPodPage({
  params,
  searchParams,
}: {
  params: { round: string; pod: string };
  searchParams: { team?: string };
}) {
  const round = Number(params.round);
  const pod = Number(params.pod);
  if (!Number.isInteger(round) || !Number.isInteger(pod)) notFound();
  const season = await resolveSeason();

  const entries = await prisma.playoffEntry.findMany({
    where: { seasonSlug: season.slug, round, pod },
    orderBy: [{ rank: "asc" }, { seed: "asc" }],
  });
  if (entries.length === 0) notFound();

  const { gameweek, started, advanceCount } = entries[0];
  const week = weekOf(gameweek);
  const year = Number(gameweek.slice(0, 4));
  const [owners, games, lastSync] = await Promise.all([
    prisma.owner.findMany({
      where: { wallet: { in: entries.map((e) => e.ownerWallet), mode: "insensitive" } },
      select: { wallet: true, displayName: true, imageUrl: true },
    }),
    week != null
      ? prisma.nflGame.findMany({ where: { season: year, week, seasonType: 2 }, orderBy: { kickoff: "asc" } })
      : Promise.resolve([]),
    prisma.syncLog.findFirst({ where: { source: "sbs-playoffs", ok: true }, orderBy: { finishedAt: "desc" }, select: { finishedAt: true } }),
  ]);
  const ownerBy = new Map(owners.map((o) => [o.wallet.toLowerCase(), o]));
  const highlight = searchParams.team ?? null;

  const teams = entries.map((e) => {
    const lineup = (Array.isArray(e.lineup) ? e.lineup : []) as unknown as LineupSpot[];
    return { ...e, lineup, counted: started ? countedSpots(lineup) : new Set<number>() };
  });

  // How many teams in this pod hold each team-position.
  const holders = new Map<string, number>();
  for (const t of teams) for (const p of new Set(t.lineup.map((l) => l.player))) holders.set(p, (holders.get(p) ?? 0) + 1);
  const consensus = [...holders.entries()].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  // Which game each NFL team plays this week (ESPN abbreviations).
  const gameByTeam = new Map<string, (typeof games)[number]>();
  for (const g of games) {
    gameByTeam.set(g.homeTeam, g);
    gameByTeam.set(g.awayTeam, g);
  }
  const gameOf = (player: string) => gameByTeam.get(espnTeam(splitPlayer(player).team)) ?? null;
  const anyNoGame = teams.some((t) => t.lineup.some((l) => !gameOf(l.player)));

  const rows = teams.map((t) => {
    const unique = t.lineup.filter((l) => holders.get(l.player) === 1).length;
    const left = t.lineup.filter((l) => {
      const g = gameOf(l.player);
      return g != null && g.status !== "final";
    }).length;
    return { ...t, unique, left };
  });

  const name = (w: string) => ownerBy.get(w)?.displayName ?? shortWallet(w);

  function Chip({ spot, idx, team }: { spot: LineupSpot; idx: number; team: (typeof rows)[number] }) {
    const shared = (holders.get(spot.player) ?? 1) - 1;
    const counting = team.counted.has(idx);
    // Only show points (and bench fading) once this spot's game has kicked off.
    const g = gameOf(spot.player);
    const played = started && (g == null || g.status !== "scheduled");
    const base = "inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] leading-4";
    const look =
      shared === 0
        ? "bg-banana-400 font-semibold text-ink-900"
        : "border border-zinc-600 text-zinc-300";
    const dim = played && !counting ? " opacity-45" : "";
    const title =
      `${spot.player}` +
      (shared === 0 ? " · only this team has it in this pod" : ` · ${shared} other team${shared === 1 ? "" : "s"} here have it too`) +
      (played ? ` · ${spot.score.toFixed(2)} pts${counting ? " (counting)" : " (bench)"}` : "");
    return (
      <span className={`${base} ${look}${dim}`} title={title}>
        {spot.player}
        {shared > 0 && <span className="text-[10px] text-zinc-500">×{shared + 1}</span>}
        {played && <span className="font-mono">{spot.score.toFixed(1)}</span>}
      </span>
    );
  }

  return (
    <main>
      <div className="mb-1 text-xs text-zinc-500">
        <Link href={`/playoffs?round=${round}`} className="hover:text-banana-400">
          ← all {ROUND_LABEL[round] ?? `round ${round}`} pods
        </Link>
      </div>
      <h1 className="mb-1 text-2xl font-bold">
        Playoff Pod #{pod} <span className="text-zinc-500">· {ROUND_LABEL[round] ?? `Round ${round}`}</span>
      </h1>
      <p className="mb-4 text-sm text-zinc-400">
        {season.name} · top {advanceCount} move on ·{" "}
        {started ? "scores are this week only, from SBS" : "everyone starts at 0, and only this week’s score counts"}
        {lastSync?.finishedAt && ` · synced ${lastSync.finishedAt.toLocaleString("en-US", { timeZone: "America/New_York" })} ET`}
      </p>

      {/* Standings */}
      <div className="mb-6 overflow-x-auto rounded-lg border border-ink-600">
        <table className="w-full text-left text-sm">
          <thead className="bg-ink-800 text-zinc-400">
            <tr>
              <th className="px-2 py-2 sm:px-3">#</th>
              <th className="px-2 py-2 sm:px-3">Team</th>
              <th className="hidden px-2 py-2 text-right sm:table-cell sm:px-3">Wk 1–14</th>
              <th className="px-2 py-2 text-right sm:px-3" title="Team-positions no one else in this pod has">
                Unique
              </th>
              {started && <th className="px-2 py-2 text-right sm:px-3">Left</th>}
              <th className="px-2 py-2 text-right sm:px-3">{started ? "Score" : "Seed"}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((t, i) => {
              const mine = highlight === t.sbsCardId || highlight === t.teamCardId;
              const advancing = started && i < advanceCount;
              return (
                <tr
                  key={t.sbsCardId}
                  className={`border-t border-ink-600 ${mine ? "bg-banana-400/15" : advancing ? "bg-banana-400/5" : ""} ${
                    i === advanceCount - 1 ? "border-b-2 border-b-banana-400/60" : ""
                  }`}
                >
                  <td className="px-2 py-2 text-zinc-400 sm:px-3">{t.rank ?? i + 1}</td>
                  <td className="px-2 py-2 sm:px-3">
                    <div className="flex items-center gap-2">
                      <OwnerAvatar imageUrl={ownerBy.get(t.ownerWallet)?.imageUrl} />
                      <div className="min-w-0">
                        <Link href={`/owner/${t.ownerWallet}`} className="block max-w-[9rem] truncate hover:text-banana-400 sm:max-w-none">
                          {name(t.ownerWallet)}
                        </Link>
                        <div className="text-xs text-zinc-500">
                          {t.teamCardId ? (
                            <Link href={`/team/${season.slug}/${t.teamCardId}`} className="hover:text-banana-400">
                              #{t.teamCardId}
                            </Link>
                          ) : (
                            t.leagueName
                          )}
                          {" · "}
                          {t.level}
                          {t.via && ` · ${VIA_LABEL[t.via] ?? t.via}`}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="hidden px-2 py-2 text-right font-mono text-zinc-400 sm:table-cell sm:px-3">
                    {t.regularSeasonPoints?.toFixed(2) ?? "—"}
                  </td>
                  <td className="px-2 py-2 text-right font-mono sm:px-3">{t.unique}/15</td>
                  {started && <td className="px-2 py-2 text-right font-mono text-zinc-400 sm:px-3">{t.left}</td>}
                  <td className="px-2 py-2 text-right font-mono font-semibold sm:px-3">
                    {started ? t.score.toFixed(2) : t.seed ?? "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Sweat board */}
      <h2 className="mb-1 text-lg font-semibold">Sweat board</h2>
      <p className="mb-2 text-sm text-zinc-400">
        Every team-position in the pod, lined up by game in kickoff order.{" "}
        <span className="rounded bg-banana-400 px-1.5 py-0.5 text-[11px] font-semibold text-ink-900">Filled</span> = only that
        team has it, so it can swing the pod.{" "}
        <span className="rounded border border-zinc-600 px-1.5 py-0.5 text-[11px] text-zinc-300">Outlined ×n</span> = n teams
        here share it, so it scores the same for all of them.
        {started && " Faded = on the bench this week (not in the best-ball lineup)."}
      </p>
      {/* Wider than the page column on big screens so all ten teams fit. */}
      <div className="relative left-1/2 mb-6 w-[min(calc(100vw-2rem),88rem)] -translate-x-1/2 overflow-x-auto rounded-lg border border-ink-600">
        <table className="w-full text-left text-xs">
          <thead className="bg-ink-800 text-zinc-400">
            <tr>
              <th className="sticky left-0 z-10 bg-ink-800 px-2 py-2 font-normal">Game</th>
              {rows.map((t) => {
                const mine = highlight === t.sbsCardId || highlight === t.teamCardId;
                return (
                  <th key={t.sbsCardId} className={`min-w-[6rem] px-2 py-2 align-bottom font-normal ${mine ? "bg-banana-400/15" : ""}`}>
                    <div className="max-w-[6.5rem] truncate font-semibold text-zinc-200">{name(t.ownerWallet)}</div>
                    <div className="text-[11px] text-zinc-500">
                      {started ? `${t.rank ?? "—"} · ${t.score.toFixed(1)}` : `seed ${t.seed ?? "—"}`}
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {[...games.map((g) => ({ key: g.espnEventId, g })), ...(anyNoGame ? [{ key: "none", g: null }] : [])].map(({ key, g }) => (
              <tr key={key} className="border-t border-ink-600">
                <td className="sticky left-0 z-10 whitespace-nowrap bg-ink-900 px-2 py-2 align-top">
                  {g ? (
                    <>
                      <div className="font-semibold text-zinc-200">
                        {g.awayTeam} @ {g.homeTeam}
                      </div>
                      <div className="text-[11px] text-zinc-500">
                        {g.status === "scheduled"
                          ? `${kickoffFmt.format(g.kickoff)} ET`
                          : `${g.awayScore ?? 0}–${g.homeScore ?? 0} ${g.status === "final" ? "final" : "live"}`}
                      </div>
                    </>
                  ) : (
                    <div className="text-zinc-500">No game</div>
                  )}
                </td>
                {rows.map((t) => {
                  const mine = highlight === t.sbsCardId || highlight === t.teamCardId;
                  const spots = t.lineup
                    .map((l, idx) => ({ l, idx }))
                    .filter(({ l }) => (g ? gameOf(l.player)?.espnEventId === g.espnEventId : !gameOf(l.player)));
                  return (
                    <td key={t.sbsCardId} className={`px-2 py-2 align-top ${mine ? "bg-banana-400/10" : ""}`}>
                      <div className="flex flex-col items-start gap-1">
                        {spots.map(({ l, idx }) => (
                          <Chip key={idx} spot={l} idx={idx} team={t} />
                        ))}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {consensus.length > 0 && (
        <>
          <h2 className="mb-1 text-lg font-semibold">Pod chalk</h2>
          <p className="mb-2 text-sm text-zinc-400">Team-positions three or more teams here are sharing.</p>
          <div className="flex flex-wrap gap-2">
            {consensus.map(([player, n]) => (
              <span key={player} className="rounded-full border border-ink-600 bg-ink-800 px-3 py-1 text-sm">
                {player} <span className="font-mono text-zinc-400">×{n}</span>
              </span>
            ))}
          </div>
        </>
      )}
    </main>
  );
}
