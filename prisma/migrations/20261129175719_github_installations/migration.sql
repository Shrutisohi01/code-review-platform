-- AlterTable
ALTER TABLE "Review" ADD COLUMN     "baseSha" TEXT,
ADD COLUMN     "githubPr" INTEGER,
ADD COLUMN     "githubRepo" TEXT,
ADD COLUMN     "headSha" TEXT;

-- CreateTable
CREATE TABLE "GithubInstallation" (
    "userId" TEXT NOT NULL,
    "installationId" INTEGER NOT NULL,
    "accountLogin" TEXT NOT NULL,
    "accountType" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GithubInstallation_pkey" PRIMARY KEY ("userId","installationId")
);

-- AddForeignKey
ALTER TABLE "GithubInstallation" ADD CONSTRAINT "GithubInstallation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
