/**
 * Dataset format. Each case is source code in which known defects are marked with a trailing
 * "§§<category>" (optionally "§§<category>|<also>" to accept a second category for the same lines).
 * The markers are stripped before anything is sent to a provider; line numbers do not change.
 */
export type Category = "bug" | "security" | "performance" | "maintainability";
export type Role = "buggy" | "fixed" | "clean";

export interface RawCase {
  id: string;
  /** buggy and fixed versions of the same code share a pair id. */
  pair?: string;
  role: Role;
  path: string;
  code: string;
}

export interface Defect {
  category: Category;
  /** Other categories that are also a fair label for these lines (not scored as false positives). */
  also: Category[];
  startLine: number;
  endLine: number;
}

export interface Case {
  id: string;
  pair?: string;
  role: Role;
  path: string;
  /** Code exactly as sent to the provider (markers removed). */
  code: string;
  defects: Defect[];
}

const MARK = /\s*§§([a-z]+)(?:\|([a-z|]+))?\s*$/;
const CATEGORIES: Category[] = ["bug", "security", "performance", "maintainability"];
const isCategory = (v: string): v is Category => (CATEGORIES as string[]).includes(v);

export function parseCase(raw: RawCase): Case {
  const lines = raw.code.replace(/^\n/, "").replace(/\n$/, "").split("\n");
  const defects: Defect[] = [];
  const clean = lines.map((line, i) => {
    const m = MARK.exec(line);
    if (!m) return line;
    const category = m[1]!;
    const also = (m[2] ?? "").split("|").filter(Boolean);
    if (!isCategory(category) || also.some((a) => !isCategory(a))) throw new Error(`${raw.id}: unknown category in marker on line ${i + 1}`);
    const n = i + 1;
    const last = defects.at(-1);
    if (last && last.category === category && last.endLine === n - 1) last.endLine = n;
    else defects.push({ category, also: also as Category[], startLine: n, endLine: n });
    return line.slice(0, m.index);
  });
  if (raw.role !== "buggy" && defects.length) throw new Error(`${raw.id}: only buggy cases may contain defect markers`);
  if (raw.role === "buggy" && !defects.length) throw new Error(`${raw.id}: a buggy case needs at least one marker`);
  return { id: raw.id, pair: raw.pair, role: raw.role, path: raw.path, code: clean.join("\n"), defects };
}

export function parseDataset(raw: RawCase[]): Case[] {
  const cases = raw.map(parseCase);
  const ids = new Set<string>();
  for (const c of cases) {
    if (ids.has(c.id)) throw new Error(`duplicate case id ${c.id}`);
    ids.add(c.id);
    if (/§§/.test(c.code)) throw new Error(`${c.id}: marker left in code`);
  }
  const pairs = new Map<string, Role[]>();
  for (const c of cases) if (c.pair) pairs.set(c.pair, [...(pairs.get(c.pair) ?? []), c.role]);
  for (const [id, roles] of pairs) {
    if (roles.length !== 2 || !roles.includes("buggy") || !roles.includes("fixed")) throw new Error(`pair ${id} must be one buggy and one fixed case`);
  }
  return cases;
}
