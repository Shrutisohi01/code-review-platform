-- CreateTable
CREATE TABLE "Publication" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "headSha" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "commentCount" INTEGER NOT NULL,
    "githubReviewId" TEXT,
    "githubUrl" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Publication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublishedFinding" (
    "reviewId" TEXT NOT NULL,
    "findingId" TEXT NOT NULL,
    "publicationId" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,

    CONSTRAINT "PublishedFinding_pkey" PRIMARY KEY ("reviewId","findingId")
);

-- CreateIndex
CREATE INDEX "Publication_reviewId_idx" ON "Publication"("reviewId");

-- CreateIndex
CREATE INDEX "Publication_userId_createdAt_idx" ON "Publication"("userId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "Publication" ADD CONSTRAINT "Publication_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "Review"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublishedFinding" ADD CONSTRAINT "PublishedFinding_publicationId_fkey" FOREIGN KEY ("publicationId") REFERENCES "Publication"("id") ON DELETE CASCADE ON UPDATE CASCADE;
