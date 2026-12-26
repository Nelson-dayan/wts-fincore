import mongoose, { Model } from "mongoose";
import { MigrationSchema, type MigrationDoc } from "@/lib/db/schemas/migration.schema";

export const MigrationModel: Model<MigrationDoc> =
  (mongoose.models.Migration as Model<MigrationDoc>) ||
  mongoose.model<MigrationDoc>("Migration", MigrationSchema);
