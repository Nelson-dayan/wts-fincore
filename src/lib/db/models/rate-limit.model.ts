import mongoose, { Model } from "mongoose";
import { RateLimitSchema, type RateLimitDoc } from "@/lib/db/schemas/rate-limit.schema";

export const RateLimitModel: Model<RateLimitDoc> =
  (mongoose.models.RateLimit as Model<RateLimitDoc>) ||
  mongoose.model<RateLimitDoc>("RateLimit", RateLimitSchema);
