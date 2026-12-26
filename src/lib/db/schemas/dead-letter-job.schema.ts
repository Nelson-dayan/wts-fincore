import { Schema } from "mongoose";

export type DeadLetterStatus = "PENDING" | "RETRYING" | "RESOLVED" | "EXHAUSTED";

export interface DeadLetterJobDoc {
  jobType: string;
  idempotencyKey?: string;
  payload: Record<string, unknown>;
  errorMessage: string;
  attempts: number;
  maxAttempts: number;
  status: DeadLetterStatus;
  nextRetryAt: Date;
  resolvedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export const DeadLetterJobSchema = new Schema<DeadLetterJobDoc>(
  {
    jobType: { type: String, required: true, index: true },
    idempotencyKey: { type: String, unique: true, sparse: true },
    payload: { type: Schema.Types.Mixed, required: true, default: {} },
    errorMessage: { type: String, required: true },
    attempts: { type: Number, required: true, default: 1 },
    maxAttempts: { type: Number, required: true, default: 5 },
    status: {
      type: String,
      enum: ["PENDING", "RETRYING", "RESOLVED", "EXHAUSTED"],
      required: true,
      default: "PENDING",
      index: true,
    },
    nextRetryAt: { type: Date, required: true, index: true },
    resolvedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
