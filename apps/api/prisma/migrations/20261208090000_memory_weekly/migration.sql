-- AlterTable
ALTER TABLE "MealPlan" ADD COLUMN     "dayIndex" INTEGER,
ADD COLUMN     "mealDate" DATE,
ADD COLUMN     "weeklyTableId" TEXT;

-- CreateTable
CREATE TABLE "FoodEvent" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "actorId" TEXT,
    "type" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "payload" JSONB NOT NULL,
    "source" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FoodEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FamilyFact" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "predicate" TEXT NOT NULL,
    "object" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "evidenceEventIds" JSONB NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "lastConfirmedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "visibility" TEXT NOT NULL DEFAULT 'family',
    "status" TEXT NOT NULL DEFAULT 'active',
    "confirmedByUser" BOOLEAN NOT NULL DEFAULT false,
    "severity" TEXT,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FamilyFact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MemoryAuditLog" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "factId" TEXT,
    "detail" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MemoryAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WeeklyTable" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "weekStart" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "theme" TEXT,
    "days" JSONB NOT NULL,
    "shoppingListId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "WeeklyTable_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PantryItem" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION,
    "unit" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "source" TEXT NOT NULL,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'available',

    CONSTRAINT "PantryItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FoodEvent_spaceId_occurredAt_idx" ON "FoodEvent"("spaceId", "occurredAt");

-- CreateIndex
CREATE INDEX "FamilyFact_spaceId_status_predicate_idx" ON "FamilyFact"("spaceId", "status", "predicate");

-- CreateIndex
CREATE UNIQUE INDEX "FamilyFact_spaceId_subject_predicate_object_key" ON "FamilyFact"("spaceId", "subject", "predicate", "object");

-- CreateIndex
CREATE INDEX "MemoryAuditLog_spaceId_createdAt_idx" ON "MemoryAuditLog"("spaceId", "createdAt");

-- CreateIndex
CREATE INDEX "WeeklyTable_spaceId_weekStart_idx" ON "WeeklyTable"("spaceId", "weekStart");

-- CreateIndex
CREATE UNIQUE INDEX "PantryItem_spaceId_normalizedName_unit_key" ON "PantryItem"("spaceId", "normalizedName", "unit");

-- CreateIndex
CREATE UNIQUE INDEX "MealPlan_spaceId_weeklyTableId_dayIndex_key" ON "MealPlan"("spaceId", "weeklyTableId", "dayIndex");

-- AddForeignKey
ALTER TABLE "MealPlan" ADD CONSTRAINT "MealPlan_weeklyTableId_fkey" FOREIGN KEY ("weeklyTableId") REFERENCES "WeeklyTable"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FoodEvent" ADD CONSTRAINT "FoodEvent_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "FamilySpace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FamilyFact" ADD CONSTRAINT "FamilyFact_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "FamilySpace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryAuditLog" ADD CONSTRAINT "MemoryAuditLog_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "FamilySpace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WeeklyTable" ADD CONSTRAINT "WeeklyTable_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "FamilySpace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PantryItem" ADD CONSTRAINT "PantryItem_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "FamilySpace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
