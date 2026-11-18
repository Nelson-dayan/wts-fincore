import { Schema, Types } from "mongoose";
import { schemaOptions } from "@/lib/db/schemas/shared.schema";

export interface IRevokedSession {
  jti: string;
  userId?: Types.ObjectId;
  revokedAt: Date;
  expiresAt: Date;
  reason: string;
}

export const revokedSessionSchema = new Schema<IRevokedSession>(
  {
    jti: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      index: true,
    },
    revokedAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: { expires: 0 }, // TTL index: MongoDB automatically cleans up expired tokens
    },
    reason: {
      type: String,
      default: "logout",
      trim: true,
    },
  },
  schemaOptions
);

