CREATE TABLE "rate_limits" (
    "key" TEXT NOT NULL,
    "attemptsAt" TIMESTAMPTZ(3)[] NOT NULL DEFAULT ARRAY[]::TIMESTAMPTZ(3)[],
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "rate_limits_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "rate_limits_expiresAt_idx" ON "rate_limits"("expiresAt");
