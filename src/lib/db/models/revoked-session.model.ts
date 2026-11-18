import { model, models, Model } from "mongoose";
import { revokedSessionSchema, IRevokedSession } from "@/lib/db/schemas/revoked-session.schema";

export const RevokedSessionModel: Model<IRevokedSession> =
  models.RevokedSession || model<IRevokedSession>("RevokedSession", revokedSessionSchema);

