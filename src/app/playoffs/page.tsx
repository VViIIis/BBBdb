import Link from "@/components/Link";
import OwnerAvatar from "@/components/OwnerAvatar";
import { prisma } from "@/lib/db";
import { resolveSeason } from "@/lib/seasons";
import { getPlayoffRounds, ROUND_LABEL } from "@/lib/playoffs";

export const dynamic = "force-dynamic";

function shortWallet(wallet: string) {
  return `${wallet.slice(0, 6)}…${wallet.slice(-4)}`;
}

export default async function PlayoffsPage({
  searchParams,
}: {
  searchParams: { round?: string; q?: string };
}) {
  const season = await resolveSeason();
  const rounds = await getPlayoffRounds(season.slug);
  const q = (searchParams.q ?? "").trim().slice(0, 64);

  if (rounds.length === 0) {
    return (
      <main>
        <h1 className="mb-1 text-2xl font-bold">Playoffs</h1>
        <p className="text-sm text-zinc-400">
          {season.name} playoff pods aren&rsquo;t synced yet. They appear here once SBS publishes Week 15&rsquo;s pods.
        </p>
      </main>
    );
  }

  const requested = Number(searchParams.round);
  const current = rounds.find((r) => r.round === requested) ?? rounds[rounds.length - 1];

  // Owner search: username (partial, any case) or wallet (prefix).
  let mine: { pod: number; sbsCardId: string; leagueName: string; seed: number | null; rank: number | null; score: number; ownerWallet: string }[] = [];
  let matchedOwners = 0;
  if (q) {
    const owners = await prisma.owner.findMany({
      where: {
        OR: [
          { displayName: { contains: q, mode: "insensitive" } },
          { wallet: { startsWith: q.toLowerCase() } },
        ],
      },
      select: { wallet: true },
      take: 50,
    });
    matchedOwners = owners.length;
    mine = await prisma.playoffEntry.findMany({
      where: { seasonSlug: season.slug, round: current.round, ownerWallet: { in: owners.map((o) => o.wallet.toLowerCase()) } },
      select: { pod: true, sbsCardId: true, leagueName: true, seed: true, rank: true, score: true, ownerWallet: true },
      orderBy: [{ pod: "asc" }],
    });
  }

  // Every pod at a glance: its top 2 right now (by SBS's own rank).
  const leaders = await prisma.playoffEntry.findMany({
    where: { seasonSlug: season.slug, round: current.round, rank: { lte: 2 } },
    select: { pod: true, rank: true, score: true, ownerWallet: true, sbsCardId: true, seed: true },
    orderBy: [{ pod: "asc" }, { rank: "asc" }],
  });
  const wallets = [...new Set([...leaders.map((l) => l.ownerWallet), ...mine.map((m) => m.ownerWallet)])];
  const owners = await prisma.owner.findMany({
    where: { wallet: { in: wallets, mode: "insensitive" } },
    select: { wallet: true, displayName: true, imageUrl: true },
  });
  const ownerBy = new Map(owners.map((o) => [o.wallet.toLowerCase(), o]));
  const name = (w: string) => ownerBy.get(w)?.displayName ?? shortWallet(w);
  const podsByNumber = new Map<number, typeof leaders>();
  for (const l of leaders) podsByNumber.set(l.pod, [...(podsByNumber.get(l.pod) ?? []), l]);

  return (
    <main>
      <h1 className="mb-1 text-2xl font-bold">Playoffs</h1>
      <p className="mb-4 text-sm text-zinc-400">
        {season.name} · {ROUND_LABEL[current.round] ?? `Round ${current.round}`} · {current.pods} pods of 10,{" "}
        {current.teams.toLocaleString()} teams. The top 2 in each pod move on. Open a pod to see who you&rsquo;re
        sweating, game by game.
      </p>

      <div className="mb-4 flex flex-wrap gap-2">
        {rounds.map((r) => (
          <Link
            key={r.round}
            href={`/playoffs?round=${r.round}${q ? `&q=${encodeURIComponent(q)}` : ""}`}
            className={`rounded-full px-3 py-1 text-sm ${
              r.round === current.round ? "bg-banana-400 font-semibold text-ink-900" : "bg-ink-800 text-zinc-300 hover:bg-ink-700"
            }`}
          >
            {ROUND_LABEL[r.round] ?? `Round ${r.round}`}
          </Link>
        ))}
      </div>

      <form action="/playoffs" method="GET" className="mb-3 flex gap-2 sm:w-96">
        <input type="hidden" name="round" value={current.round} />
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder="Find your pods: username or wallet"
          className="w-full rounded-lg border border-ink-600 bg-ink-800 px-3 py-2 text-sm outline-none focus:border-banana-400"
        />
        <button type="submit" className="shrink-0 rounded-lg bg-banana-400 px-3 py-2 text-sm font-semibold text-ink-900 hover:bg-banana-500">
          Find
        </button>
      </form>

      {q && (
        <section className="mb-8">
          {mine.length === 0 ? (
            <p className="text-sm text-zinc-400">
              {matchedOwners === 0 ? `No owner matches “${q}”.` : `No ${ROUND_LABEL[current.round] ?? "playoff"} teams for “${q}”.`}{" "}
              <Link href={`/playoffs?round=${current.round}`} className="text-banana-400 hover:underline">
                clear
              </Link>
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {mine.map((m) => (
                <Link
                  key={`${m.pod}-${m.sbsCardId}`}
                  href={`/playoffs/${current.round}/${m.pod}?team=${encodeURIComponent(m.sbsCardId)}`}
                  className="flex items-center justify-between rounded-lg border border-banana-400/40 bg-banana-400/5 px-3 py-2 hover:border-banana-400"
                >
                  <span>
                    <span className="font-semibold">Pod #{m.pod}</span>
                    <span className="ml-2 text-xs text-zinc-400">
                      {name(m.ownerWallet)} · {m.leagueName}
                      {m.seed != null && ` · seed ${m.seed}`}
                    </span>
                  </span>
                  <span className="font-mono text-sm text-zinc-300">
                    {current.started ? `${m.rank ?? "—"}${m.rank && m.rank <= 2 ? " ↑" : ""}` : "→"}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </section>
      )}

      <div className="overflow-x-auto rounded-lg border border-ink-600">
        <table className="w-full text-left text-sm">
          <thead className="bg-ink-800 text-zinc-400">
            <tr>
              <th className="px-2 py-2 sm:px-3">Pod</th>
              <th className="px-2 py-2 sm:px-3">{current.started ? "1st" : "Top seed"}</th>
              <th className="px-2 py-2 sm:px-3">{current.started ? "2nd" : "2nd seed"}</th>
            </tr>
          </thead>
          <tbody>
            {[...podsByNumber.entries()].map(([pod, top]) => (
              <tr key={pod} className="border-t border-ink-600 hover:bg-ink-800/60">
                <td className="px-2 py-2 sm:px-3">
                  <Link href={`/playoffs/${current.round}/${pod}`} className="font-semibold hover:text-banana-400">
                    #{pod}
                  </Link>
                </td>
                {[0, 1].map((i) => {
                  const t = top[i];
                  return (
                    <td key={i} className="px-2 py-2 sm:px-3">
                      {t ? (
                        <span className="flex items-center gap-2">
                          <OwnerAvatar imageUrl={ownerBy.get(t.ownerWallet)?.imageUrl} />
                          <span className="max-w-[7rem] truncate sm:max-w-none">{name(t.ownerWallet)}</span>
                          <span className="font-mono text-xs text-zinc-500">
                            {current.started ? t.score.toFixed(2) : t.seed != null ? `seed ${t.seed}` : ""}
                          </span>
                        </span>
                      ) : (
                        <span className="text-zinc-600">—</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}
