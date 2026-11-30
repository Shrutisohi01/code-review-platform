import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";

export class AlreadyPublishedError extends Error {
  constructor(public readonly findingIds: string[]) {
    super("Some of these findings were already published (or a publish is in doubt).");
    this.name = "AlreadyPublishedError";
  }
}

export interface ClaimItem {
  findingId: string;
  fingerprint: string;
}

/**
 * Claims findings for a publication before anything is sent. The primary key (reviewId, findingId) makes a
 * second claim fail, which is the duplicate guard (GitHub offers no idempotency key).
 */
export async function claimPublication(userId: string, reviewId: string, headSha: string, items: ClaimItem[]): Promise<string> {
  try {
    return await db().$transaction(async (tx) => {
      const owned = await tx.review.findFirst({ where: { id: reviewId, userId }, select: { id: true } });
      if (!owned) throw new Error("review not found");
      const pub = await tx.publication.create({ data: { reviewId, userId, headSha, status: "claimed", commentCount: items.length } });
      await tx.publishedFinding.createMany({ data: items.map((i) => ({ reviewId, findingId: i.findingId, fingerprint: i.fingerprint, publicationId: pub.id })) });
      return pub.id;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const taken = await db().publishedFinding.findMany({ where: { reviewId, findingId: { in: items.map((i) => i.findingId) } }, select: { findingId: true } });
      throw new AlreadyPublishedError(taken.map((t) => t.findingId));
    }
    throw e;
  }
}

/**
 * posted: keep the claims. failed: GitHub definitely refused, release the claims so the user can retry.
 * unknown: the request may have been applied; claims stay so it cannot be sent twice.
 */
export async function finishPublication(id: string, outcome: { status: "posted"; githubReviewId: string; githubUrl: string | null } | { status: "failed" | "unknown"; error: string }): Promise<void> {
  if (outcome.status === "posted") {
    await db().publication.update({ where: { id }, data: { status: "posted", githubReviewId: outcome.githubReviewId, githubUrl: outcome.githubUrl } });
    return;
  }
  await db().$transaction([
    db().publication.update({ where: { id }, data: { status: outcome.status, error: outcome.error.slice(0, 300) } }),
    ...(outcome.status === "failed" ? [db().publishedFinding.deleteMany({ where: { publicationId: id } })] : []),
  ]);
}

export async function listPublications(userId: string, reviewId: string) {
  const rows = await db().publication.findMany({
    where: { reviewId, userId },
    orderBy: { createdAt: "desc" },
    include: { findings: { select: { findingId: true } } },
  });
  return rows.map((r) => ({ id: r.id, status: r.status, headSha: r.headSha, commentCount: r.commentCount, githubUrl: r.githubUrl, error: r.error, createdAt: r.createdAt, findingIds: r.findings.map((f) => f.findingId) }));
}
