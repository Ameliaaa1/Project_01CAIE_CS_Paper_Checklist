CREATE TABLE "AiCoachDailyUsage" (
    "userId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "used" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "AiCoachDailyUsage_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "AiCoachDailyUsage"
ADD CONSTRAINT "AiCoachDailyUsage_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
