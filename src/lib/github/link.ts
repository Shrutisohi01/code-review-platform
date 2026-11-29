import type { InstallationInfo } from "./client";

/**
 * Only installations on the user's own personal account may be linked. For an organisation the app
 * could not later tell whether the user is still a member, so a former member would keep read access.
 */
export function personalInstallations(userLogin: string, installations: InstallationInfo[]): InstallationInfo[] {
  const me = userLogin.toLowerCase();
  return installations.filter((i) => i.accountType === "User" && i.accountLogin.toLowerCase() === me);
}
