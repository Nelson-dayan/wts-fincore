import crypto from "node:crypto";
import { connectDB } from "@/lib/db/connect";
import { MigrationModel } from "@/lib/db/models/migration.model";
import { InvoiceModel } from "@/lib/db/models/invoice.model";
import { RateLimitModel } from "@/lib/db/models/rate-limit.model";
import { RevokedSessionModel } from "@/lib/db/models/revoked-session.model";
import { DeadLetterJobModel } from "@/lib/db/models/dead-letter-job.model";

export interface DbMigration {
  version: number;
  name: string;
  up: () => Promise<void>;
}

export const MIGRATIONS: DbMigration[] = [
  {
    version: 1,
    name: "001_ensure_security_ttl_and_invoice_backfill",
    up: async () => {
      await Promise.all([
        RateLimitModel.syncIndexes(),
        RevokedSessionModel.syncIndexes(),
        DeadLetterJobModel.syncIndexes(),
      ]);

      await InvoiceModel.updateMany(
        {
          $or: [
            { lifecycleStatus: { $exists: false } },
            { paymentStatus: { $exists: false } },
          ],
        },
        {
          $set: {
            lifecycleStatus: "DRAFT",
            paymentStatus: "UNPAID",
          },
        }
      );
    },
  },
];

export async function runPendingMigrations(): Promise<{
  applied: Array<{ version: number; name: string }>;
  skipped: number;
}> {
  await connectDB();

  // Distributed lock via CounterModel to prevent concurrent migration execution
  const { CounterModel } = await import("@/lib/db/models/counter.model");
  const lockDoc = await CounterModel.findOneAndUpdate(
    { key: "DB_MIGRATION_LOCK", fiscalYear: "SYSTEM" },
    { $inc: { sequenceValue: 1 } },
    { upsert: true, returnDocument: "after" }
  ).lean();
  if (!lockDoc) {
    throw new Error("Failed to acquire migration lock");
  }

  const existing = await MigrationModel.find().select("version checksum").lean();
  const existingMap = new Map(existing.map((m) => [m.version, m.checksum]));

  const applied: Array<{ version: number; name: string }> = [];
  let skipped = 0;

  for (const migration of [...MIGRATIONS].sort((a, b) => a.version - b.version)) {
    const checksum = crypto
      .createHash("sha256")
      .update(`${migration.version}:${migration.name}:${migration.up.toString()}`)
      .digest("hex");

    if (existingMap.has(migration.version)) {
      if (existingMap.get(migration.version) !== checksum) {
        throw new Error(
          `MIGRATION_CHECKSUM_MISMATCH for v${migration.version} (${migration.name}). Refuse to mutate applied migration.`
        );
      }
      skipped++;
      continue;
    }

    await migration.up();
    await MigrationModel.create({
      version: migration.version,
      name: migration.name,
      checksum,
      appliedAt: new Date(),
    });
    applied.push({ version: migration.version, name: migration.name });
  }

  return { applied, skipped };
}
