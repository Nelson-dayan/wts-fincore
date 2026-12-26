import mongoose, { Model } from "mongoose";
import { DeadLetterJobSchema, type DeadLetterJobDoc } from "@/lib/db/schemas/dead-letter-job.schema";

export const DeadLetterJobModel: Model<DeadLetterJobDoc> =
  (mongoose.models.DeadLetterJob as Model<DeadLetterJobDoc>) ||
  mongoose.model<DeadLetterJobDoc>("DeadLetterJob", DeadLetterJobSchema);
