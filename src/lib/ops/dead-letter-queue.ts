import { connectDB } from "@/lib/db/connect";
import { DeadLetterJobModel } from "@/lib/db/models/dead-letter-job.model";
import { sendOpsAlert } from "./uptime-alert";

export async function enqueueDeadLetterJob(params: {
  jobType: string;
  payload: Record<string, unknown>;
  errorMessage: string;
  idempotencyKey?: string;
  maxAttempts?: number;
}): Promise<string | null> {
  try {
    await connectDB();
    if (params.idempotencyKey) {
      const existing = await DeadLetterJobModel.findOne({
        idempotencyKey: params.idempotencyKey,
      })
        .select("_id")
        .lean();
      if (existing) return String(existing._id);
    }

    const doc = await DeadLetterJobModel.create({
      jobType: params.jobType,
      idempotencyKey: params.idempotencyKey,
      payload: params.payload,
      errorMessage: params.errorMessage.slice(0, 1000),
      attempts: 1,
      maxAttempts: params.maxAttempts ?? 5,
      status: "PENDING",
      nextRetryAt: new Date(Date.now() + 60 * 1000),
    });

    await sendOpsAlert({
      level: "warning",
      title: `Dead-letter job enqueued: ${params.jobType}`,
      details: { jobId: String(doc._id), errorMessage: doc.errorMessage },
    });

    return String(doc._id);
  } catch (err) {
    console.error("[DLQ_ENQUEUE_ERROR]", err);
    return null;
  }
}

export async function getDeadLetterStats(): Promise<{
  pending: number;
  exhausted: number;
}> {
  await connectDB();
  const [pending, exhausted] = await Promise.all([
    DeadLetterJobModel.countDocuments({ status: { $in: ["PENDING", "RETRYING"] } }),
    DeadLetterJobModel.countDocuments({ status: "EXHAUSTED" }),
  ]);
  return { pending, exhausted };
}

export type DeadLetterHandler = (
  payload: Record<string, unknown>
) => Promise<{ ok: boolean; error?: string }>;

/**
 * Claims and processes due dead-letter jobs atomically with exponential backoff.
 * Prevents duplicate delivery via atomic status transition PENDING -> RETRYING.
 */
export async function processDeadLetterQueue(
  handlers: Record<string, DeadLetterHandler>,
  batchLimit = 10
): Promise<{ processed: number; resolved: number; exhausted: number }> {
  await connectDB();
  let processed = 0;
  let resolved = 0;
  let exhausted = 0;

  for (let i = 0; i < batchLimit; i++) {
    const now = new Date();
    const job = await DeadLetterJobModel.findOneAndUpdate(
      {
        status: "PENDING",
        nextRetryAt: { $lte: now },
      },
      { $set: { status: "RETRYING" } },
      { sort: { nextRetryAt: 1 }, returnDocument: "after" }
    );

    if (!job) break;
    processed++;

    const handler = handlers[job.jobType];
    if (!handler) {
      await DeadLetterJobModel.updateOne(
        { _id: job._id },
        {
          $set: {
            status: "EXHAUSTED",
            errorMessage: `No handler registered for jobType: ${job.jobType}`,
          },
        }
      );
      exhausted++;
      continue;
    }

    let result: { ok: boolean; error?: string };
    try {
      result = await handler(job.payload);
    } catch (err) {
      result = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    if (result.ok) {
      await DeadLetterJobModel.updateOne(
        { _id: job._id },
        { $set: { status: "RESOLVED", resolvedAt: new Date() } }
      );
      resolved++;
    } else {
      const nextAttempts = job.attempts + 1;
      const isExhausted = nextAttempts >= job.maxAttempts;
      const backoffMs = Math.min(60 * 60 * 1000, 60_000 * Math.pow(2, nextAttempts));

      await DeadLetterJobModel.updateOne(
        { _id: job._id },
        {
          $set: {
            attempts: nextAttempts,
            status: isExhausted ? "EXHAUSTED" : "PENDING",
            nextRetryAt: new Date(Date.now() + backoffMs),
            errorMessage: (result.error || "Retry failed").slice(0, 1000),
          },
        }
      );

      if (isExhausted) {
        exhausted++;
        await sendOpsAlert({
          level: "critical",
          title: `Dead-letter job exhausted: ${job.jobType}`,
          details: { jobId: String(job._id), attempts: nextAttempts },
        });
      }
    }
  }

  return { processed, resolved, exhausted };
}
