-- CreateTable
CREATE TABLE "DispatchDecision" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "outboxEventId" UUID,
    "round" INTEGER NOT NULL DEFAULT 1,
    "retryAttempt" INTEGER NOT NULL DEFAULT 0,
    "radiusMeters" INTEGER NOT NULL,
    "nearbyCount" INTEGER NOT NULL DEFAULT 0,
    "staleCount" INTEGER NOT NULL DEFAULT 0,
    "fullCount" INTEGER NOT NULL DEFAULT 0,
    "excludedCount" INTEGER NOT NULL DEFAULT 0,
    "batchRejectedCount" INTEGER NOT NULL DEFAULT 0,
    "selectedRiderId" UUID,
    "selectedDistanceMeters" DOUBLE PRECISION,
    "surgeActive" BOOLEAN NOT NULL DEFAULT false,
    "surgeRatio" DOUBLE PRECISION,
    "surgeZeroSupply" BOOLEAN NOT NULL DEFAULT false,
    "batchDetourSeconds" INTEGER,
    "outcome" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DispatchDecision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DispatchDecision_orderId_createdAt_idx" ON "DispatchDecision"("orderId", "createdAt");

-- AddForeignKey
ALTER TABLE "DispatchDecision" ADD CONSTRAINT "DispatchDecision_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- PostgreSQL guards for compact explainable dispatch counters and bounds.
ALTER TABLE "DispatchDecision" ADD CONSTRAINT dispatch_decision_non_negative_counts CHECK (
  "round" >= 1
  AND "retryAttempt" >= 0
  AND "radiusMeters" > 0
  AND "nearbyCount" >= 0
  AND "staleCount" >= 0
  AND "fullCount" >= 0
  AND "excludedCount" >= 0
  AND "batchRejectedCount" >= 0
  AND ("selectedDistanceMeters" IS NULL OR "selectedDistanceMeters" >= 0)
  AND ("batchDetourSeconds" IS NULL OR "batchDetourSeconds" >= 0)
);
