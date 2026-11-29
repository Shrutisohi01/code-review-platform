// Throwaway fixture for testing the PR review flow. Deliberately unsafe: do not copy.
export function findUser(db: { query(sql: string): unknown }, name: string) {
  return db.query("SELECT * FROM users WHERE name = '" + name + "'");
}

export function runUserScript(code: string) {
  return eval(code);
}
