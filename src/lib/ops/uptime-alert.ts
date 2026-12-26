export interface OpsAlertPayload {
  level: "info" | "warning" | "critical";
  title: string;
  details?: Record<string, unknown>;
}

const ALERT_COOLDOWN_MS = 5 * 60 * 1000;
const recentAlerts = new Map<string, number>();

/**
 * Dispatches an operational/uptime alert to OPS_ALERT_WEBHOOK_URL if configured,
 * with in-memory cooldown deduplication to prevent alert storms.
 */
export async function sendOpsAlert(alert: OpsAlertPayload): Promise<{ sent: boolean; deduplicated?: boolean }> {
  const dedupeKey = `${alert.level}:${alert.title}`;
  const now = Date.now();
  const lastSent = recentAlerts.get(dedupeKey);
  if (lastSent && now - lastSent < ALERT_COOLDOWN_MS) {
    return { sent: false, deduplicated: true };
  }
  recentAlerts.set(dedupeKey, now);

  const entry = {
    ts: new Date(now).toISOString(),
    service: "wts-fincore",
    ...alert,
  };

  if (alert.level === "critical") {
    console.error("[OPS_ALERT]", JSON.stringify(entry));
  } else {
    console.warn("[OPS_ALERT]", JSON.stringify(entry));
  }

  const webhookUrl = process.env.OPS_ALERT_WEBHOOK_URL?.trim();
  if (!webhookUrl) return { sent: true };

  try {
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(entry),
      signal: AbortSignal.timeout(3000),
    });
    return { sent: true };
  } catch (err) {
    console.error("[OPS_ALERT_WEBHOOK_ERROR]", err);
    return { sent: false };
  }
}
