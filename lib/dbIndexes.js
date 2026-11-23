// lib/dbIndexes.js
// Idempotent, non-destructive MongoDB index creation (runs at most once per warm instance).

let ensuredPromise = null;

export async function ensureDatabaseIndexes(db) {
  if (!db) return;
  if (ensuredPromise) return ensuredPromise;

  ensuredPromise = (async () => {
    try {
      await Promise.allSettled([
        db.collection("users").createIndex(
          { email: 1, type: 1, createdAt: -1 },
          { name: "idx_users_email_type_created", background: true }
        ),
        db.collection("weekly_leaderboard").createIndex(
          { weekKey: 1, score: -1, timeTakenSec: 1 },
          { name: "idx_leaderboard_week_score", background: true }
        ),
        db.collection("analytics_events").createIndex(
          { createdAt: -1, eventName: 1 },
          { name: "idx_analytics_created_event", background: true }
        ),
        db.collection("error_logs").createIndex(
          { errorHash: 1 },
          { name: "idx_error_logs_hash", background: true }
        ),
      ]);
    } catch {
      // Non-fatal: never block API requests if index creation is skipped
    }
  })();

  return ensuredPromise;
}
