-- CreateTable
CREATE TABLE "PlayoffEntry" (
    "id" TEXT NOT NULL,
    "seasonSlug" TEXT NOT NULL,
    "round" INTEGER NOT NULL,
    "pod" INTEGER NOT NULL,
    "gameweek" TEXT NOT NULL,
    "started" BOOLEAN NOT NULL,
    "advanceCount" INTEGER NOT NULL,
    "sbsCardId" TEXT NOT NULL,
    "teamCardId" TEXT,
    "ownerWallet" TEXT NOT NULL,
    "leagueName" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "seed" INTEGER,
    "via" TEXT,
    "regularSeasonPoints" DOUBLE PRECISION,
    "score" DOUBLE PRECISION NOT NULL,
    "rank" INTEGER,
    "advancing" BOOLEAN NOT NULL,
    "lineup" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlayoffEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PlayoffEntry_seasonSlug_round_pod_sbsCardId_key" ON "PlayoffEntry"("seasonSlug", "round", "pod", "sbsCardId");

-- CreateIndex
CREATE INDEX "PlayoffEntry_seasonSlug_round_pod_idx" ON "PlayoffEntry"("seasonSlug", "round", "pod");

-- CreateIndex
CREATE INDEX "PlayoffEntry_seasonSlug_ownerWallet_idx" ON "PlayoffEntry"("seasonSlug", "ownerWallet");

-- CreateIndex
CREATE INDEX "PlayoffEntry_seasonSlug_teamCardId_idx" ON "PlayoffEntry"("seasonSlug", "teamCardId");
