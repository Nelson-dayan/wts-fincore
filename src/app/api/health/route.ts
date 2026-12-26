import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/lib/db/connect";
import { getDeadLetterStats } from "@/lib/ops/dead-letter-queue";
import { sendOpsAlert } from "@/lib/ops/uptime-alert";

/**
 * Uptime & readiness health check endpoint.
 * Suitable for AWS Amplify / CloudWatch / UptimeRobot / BetterStack monitors.
 */
export async function GET() {
  const startedAt = Date.now();
  try {
    await connectDB();
    await mongoose.connection.db?.admin().ping();
    const dlq = await getDeadLetterStats();

    if (dlq.exhausted > 0) {
      void sendOpsAlert({
        level: "warning",
        title: "Dead-letter queue has exhausted jobs",
        details: dlq,
      });
    }

    return NextResponse.json(
      {
        status: "ok",
        db: "up",
        dlq,
        latencyMs: Date.now() - startedAt,
        timestamp: new Date().toISOString(),
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch (error) {
    void sendOpsAlert({
      level: "critical",
      title: "Health check failed: database unreachable",
      details: { error: error instanceof Error ? error.message : String(error) },
    });

    return NextResponse.json(
      {
        status: "degraded",
        db: "down",
        latencyMs: Date.now() - startedAt,
        timestamp: new Date().toISOString(),
      },
      {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }
}
