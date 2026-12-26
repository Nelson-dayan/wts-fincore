import { Schema } from "mongoose";

export interface MigrationDoc {
  version: number;
  name: string;
  checksum: string;
  appliedAt: Date;
}

export const MigrationSchema = new Schema<MigrationDoc>(
  {
    version: { type: Number, required: true, unique: true, index: true },
    name: { type: String, required: true },
    checksum: { type: String, required: true },
    appliedAt: { type: Date, required: true, default: Date.now },
  },
  { versionKey: false }
);
