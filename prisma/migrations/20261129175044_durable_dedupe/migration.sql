-- AlterTable
ALTER TABLE "Review" ADD COLUMN     "inputHash" TEXT;

-- CreateTable
CREATE TABLE "ReviewLock" (
    "userId" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewLock_pkey" PRIMARY KEY ("userId","hash")
);

-- CreateIndex
CREATE INDEX "Review_userId_inputHash_createdAt_idx" ON "Review"("userId", "inputHash", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "ReviewLock" ADD CONSTRAINT "ReviewLock_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
