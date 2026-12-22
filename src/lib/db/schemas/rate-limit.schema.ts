import { Schema } from "mongoose";

export interface RateLimitDoc {
  key: string;
  count: number;
  resetAt: Date;
}

export const RateLimitSchema = new Schema<RateLimitDoc>(
  {
    key: { type: String, required: true, unique: true, index: true },
    count: { type: Number, required: true, default: 1 },
    resetAt: { type: Date, required: true },
  },
  { timestamps: false, versionKey: false }
);

// Automatically expire documents once resetAt passes
RateLimitSchema.index({ resetAt: 1 }, { expireAfterSeconds: 0 });
