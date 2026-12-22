-- CreateEnum
CREATE TYPE "RouteStopType" AS ENUM ('PICKUP', 'DROPOFF');

-- CreateTable
CREATE TABLE "Route" (
    "id" UUID NOT NULL,
    "riderId" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "Route_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RouteStop" (
    "id" UUID NOT NULL,
    "routeId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "type" "RouteStopType" NOT NULL,
    "sequence" INTEGER NOT NULL,
    "completedAt" TIMESTAMPTZ,

    CONSTRAINT "RouteStop_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Route_riderId_key" ON "Route"("riderId");

-- CreateIndex
CREATE INDEX "RouteStop_routeId_completedAt_sequence_idx" ON "RouteStop"("routeId", "completedAt", "sequence");

-- CreateIndex
CREATE INDEX "RouteStop_orderId_idx" ON "RouteStop"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "RouteStop_routeId_sequence_key" ON "RouteStop"("routeId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "RouteStop_orderId_type_key" ON "RouteStop"("orderId", "type");

-- AddForeignKey
ALTER TABLE "Route" ADD CONSTRAINT "Route_riderId_fkey" FOREIGN KEY ("riderId") REFERENCES "Rider"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RouteStop" ADD CONSTRAINT "RouteStop_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "Route"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RouteStop" ADD CONSTRAINT "RouteStop_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- PostgreSQL guards for route versioning and sequence ordering.
ALTER TABLE "Route" ADD CONSTRAINT positive_route_version CHECK (version > 0);
ALTER TABLE "RouteStop" ADD CONSTRAINT positive_stop_sequence CHECK (sequence > 0);
