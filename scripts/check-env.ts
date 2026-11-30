import { checkEnv } from "../src/lib/config/env";

const r = checkEnv();
for (const m of r.required) console.log(`ERROR   ${m}`);
for (const m of r.warnings) console.log(`warning ${m}`);
console.log(r.ok ? "Configuration is sufficient to run." : "Configuration is NOT sufficient to run.");
process.exit(r.ok ? 0 : 1);
