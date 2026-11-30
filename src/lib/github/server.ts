import { db } from "@/lib/db";
import { GithubClient } from "./client";
import { loadGithubConfig } from "./config";

export const STATE_COOKIE = "gh_connect_state";

let shared: GithubClient | null = null;

/** One client per process so installation tokens are cached between requests. */
export function githubClient(): GithubClient {
  if (!shared) shared = new GithubClient(loadGithubConfig());
  return shared;
}

export const linkedInstallations = (userId: string) =>
  db().githubInstallation.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { installationId: true, accountLogin: true, createdAt: true } });

/** True only when this user has linked this installation. Every GitHub read must pass this first. */
export async function ownsInstallation(userId: string, installationId: number): Promise<boolean> {
  return (await db().githubInstallation.count({ where: { userId, installationId } })) > 0;
}
