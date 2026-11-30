// Throwaway fixture for testing comment publishing. Deliberately unsafe: do not copy.
export function findUser(db: { query(sql: string): unknown }, name: string) {
  return db.query("SELECT * FROM users WHERE name = '" + name + "'");
}

export function runUserScript(code: string) {
  return eval(code);
}

export function sumTo(n: number) {
  let total = 0;
  for (let i = 0; i <= n; i++) {
    total += i;
  }
  return total;
}
