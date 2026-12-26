import crypto from "node:crypto";
import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/lib/db/connect";
import { processDeadLetterQueue, type DeadLetterHandler } from "@/lib/ops/dead-letter-queue";
import { sendOpsAlert } from "@/lib/ops/uptime-alert";

const LOCK_ID = "dlq-cron-lock";
const LOCK_TTL_MS = 4 * 60 * 1000;
const EXEC_TIMEOUT_MS = 20_000;

function timingSafeCompare(provided: string, expected: string): boolean {
  const a = crypto.createHash("sha256").update(provided).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function extractSecret(req: Request): string {
  const auth = req.headers.get("authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  return (req.headers.get("x-cron-secret") || "").trim();
}

const DLQ_HANDLERS: Record<string, DeadLetterHandler> = {
  // Password reset tokens are never persisted in DLQ payloads; notify ops or mark safely handled.
  password_reset_email: async (payload) => {
    const to = typeof payload?.to === "string" ? payload.to : "";
    if (!to) {
      return { ok: false, error: "Missing recipient in DLQ payload" };
    }
    await sendOpsAlert({
      level: "warning",
      title: "Password reset email DLQ retry requires user re-request",
      details: { jobType: "password_reset_email" },
    });
    return { ok: true };
  },
};

export async function GET() {
  return NextResponse.json({ error: "Method Not Allowed" }, { status: 405 });
}

export async function POST(req: Request) {
  const startedAt = Date.now();
  const expectedSecret = process.env.CRON_SECRET || "";
  if (expectedSecret.length < 16) {
    return NextResponse.json(
      { error: "Cron scheduler secret is not configured" },
      { status: 503 }
    );
  }

  const providedSecret = extractSecret(req);
  if (!providedSecret || !timingSafeCompare(providedSecret, expectedSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let batchLimit = 10;
  try {
    const body = await req.json().catch(() => ({}));
    if (body && typeof body.batchLimit === "number" && Number.isFinite(body.batchLimit)) {
      batchLimit = Math.min(Math.max(Math.trunc(body.batchLimit), 1), 25);
    }
  } catch {
    // Ignore empty body
  }

  await connectDB();
  const locksCol = mongoose.connection.collection("ops_locks");
  const now = new Date();
  const lockedUntil = new Date(now.getTime() + LOCK_TTL_MS);

  let lockAcquired = false;
  try {
    const lockRes = await locksCol.findOneAndUpdate(
      {
        _id: LOCK_ID as unknown as mongoose.Types.ObjectId,
        $or: [{ lockedUntil: { $lt: now } }, { lockedUntil: { $exists: false } }],
      },
      { $set: { lockedUntil, acquiredAt: now } },
      { upsert: true, returnDocument: "after" }
    );
    lockAcquired = Boolean(lockRes);
  } catch (err: unknown) {
    const code = (err as { code?: number })?.code;
    if (code === 11000) {
      return NextResponse.json(
        { error: "DLQ cron execution already in progress" },
        { status: 409 }
      );
    }
    throw err;
  }

  if (!lockAcquired) {
    return NextResponse.json(
      { error: "DLQ cron execution already in progress" },
      { status: 409 }
    );
  }

  try {
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("DLQ_CRON_TIMEOUT")), EXEC_TIMEOUT_MS)
    );

    const summary = await Promise.race([
      processDeadLetterQueue(DLQ_HANDLERS, batchLimit),
      timeoutPromise,
    ]);

    return NextResponse.json(
      {
        ok: true,
        ...summary,
        durationMs: Date.now() - startedAt,
      },
      { status: 200 }
    );
  } catch (error) {
    const isTimeout = error instanceof Error && error.message === "DLQ_CRON_TIMEOUT";
    return NextResponse.json(
      { error: isTimeout ? "DLQ processing timed out" : "DLQ processing failed" },
      { status: isTimeout ? 504 : 500 }
    );
  } finally {
    await locksCol
      .deleteOne({ _id: LOCK_ID as unknown as mongoose.Types.ObjectId })
      .catch(() => {});
  }
}
