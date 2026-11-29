import { checkFilename, MAX_INPUT_BYTES } from "@/lib/validation/review-input";

export interface SkippedFile {
  path: string;
  reason: string;
}

export interface PreparedDiff {
  diff: string;
  included: number;
  skipped: SkippedFile[];
}

const bytes = (s: string) => new TextEncoder().encode(s).length;

/**
 * Cuts a PR's unified diff down to what the review engine accepts: files with an allowed extension,
 * no binary files, no deletions, total size within the input limit. Everything dropped is reported.
 */
export function prepareDiff(raw: string, maxBytes = MAX_INPUT_BYTES): PreparedDiff {
  const chunks = raw.split(/^(?=diff --git )/m).filter((c) => c.startsWith("diff --git "));
  const kept: string[] = [];
  const skipped: SkippedFile[] = [];
  let used = 0;
  for (const chunk of chunks) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/m.exec(chunk);
    const path = head?.[2] ?? "(unknown file)";
    if (!head) skipped.push({ path, reason: "unreadable header" });
    else if (/^deleted file mode/m.test(chunk)) skipped.push({ path, reason: "deleted file" });
    else if (/^Binary files |^GIT binary patch/m.test(chunk)) skipped.push({ path, reason: "binary file" });
    else if (!/^@@ /m.test(chunk)) skipped.push({ path, reason: "no changed lines (rename or mode change only)" });
    else if (checkFilename(path)) skipped.push({ path, reason: "unsupported file type" });
    else if (chunk.includes("\0")) skipped.push({ path, reason: "binary content" });
    else if (used + bytes(chunk) > maxBytes) skipped.push({ path, reason: "over the size limit" });
    else {
      kept.push(chunk);
      used += bytes(chunk);
    }
  }
  return { diff: kept.join(""), included: kept.length, skipped };
}
