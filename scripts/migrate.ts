try {
  process.loadEnvFile?.(".env");
} catch {
  // Ignore if .env is not present
}

import { runPendingMigrations } from "../src/lib/db/migrations";

async function main() {
  const result = await runPendingMigrations();
  console.log(
    `[Migrations] Applied: ${result.applied.length}, Skipped (already applied): ${result.skipped}`
  );
  for (const m of result.applied) {
    console.log(`  - v${m.version}: ${m.name}`);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error("[Migrations] Failed:", err);
  process.exit(1);
});
