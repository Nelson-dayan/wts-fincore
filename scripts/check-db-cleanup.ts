try {
  process.loadEnvFile?.(".env");
} catch {}
import { connectDB } from "../src/lib/db/connect";
import { UserModel } from "../src/lib/db/models";
import { RateLimitModel } from "../src/lib/db/models/rate-limit.model";
import { RevokedSessionModel } from "../src/lib/db/models/revoked-session.model";
import { DeadLetterJobModel } from "../src/lib/db/models/dead-letter-job.model";

async function check() {
  await connectDB();
  const testUsers = await UserModel.countDocuments({ email: /^adv-reset-/ });
  const testRevoked = await RevokedSessionModel.countDocuments({ jti: /^(test-|adv-)/ });
  const testRl = await RateLimitModel.countDocuments({ key: /^test:/ });
  const dlqCount = await DeadLetterJobModel.countDocuments({});
  console.log("DB_CLEANUP_STATUS:", JSON.stringify({ testUsers, testRevoked, testRl, dlqCount }));
  process.exit(0);
}
check().catch((e) => {
  console.error(e);
  process.exit(1);
});
