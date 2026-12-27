import type { Env } from "../types";

/**
 * Must stay longer than the longest scheduled backup life (90 days), or a
 * restore could bring back something deleted before the log's oldest row.
 */
export const DELETION_LOG_DAYS = 120;

export async function purgeDeletionLog(env: Env, now: Date): Promise<void> {
  await env.DB.prepare(`DELETE FROM deletion_log WHERE deleted_at <= ?`)
    .bind(new Date(now.getTime() - DELETION_LOG_DAYS * 86_400_000).toISOString())
    .run();
}
