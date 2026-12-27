interface SessionTimingMessage {
  role?: unknown;
}

interface SessionTimingEntry {
  type?: unknown;
  id?: unknown;
  timestamp?: unknown;
  message?: SessionTimingMessage;
}

interface SessionTimingManager {
  getEntries?: () => readonly unknown[];
  getBranch?: () => readonly unknown[];
}

const TIMING_ENTRY_TYPES = new Set(["message", "compaction", "branch_summary", "custom_message"]);

function isTimingEntry(entry: SessionTimingEntry): boolean {
  return typeof entry.type === "string" && TIMING_ENTRY_TYPES.has(entry.type);
}

/**
 * Estimate cumulative active time from the append-only session log.
 *
 * Mirrors Pi Web's Session Info metric: gaps ending at user messages or
 * user-initiated bash executions are treated as human idle and excluded,
 * while all other timing entries count the gap from the previous timing entry.
 */
export function computeSessionTotalActiveMs(entries: readonly unknown[]): number {
  let totalActiveMs = 0;
  let previousTimestamp: number | undefined;

  for (const rawEntry of entries) {
    if (typeof rawEntry !== "object" || rawEntry === null) continue;
    const entry = rawEntry as SessionTimingEntry;
    if (!isTimingEntry(entry)) continue;
    if (typeof entry.timestamp !== "string") continue;

    const timestamp = Date.parse(entry.timestamp);
    if (!Number.isFinite(timestamp)) continue;

    const role = entry.type === "message" ? entry.message?.role : undefined;
    if (role === "user" || role === "bashExecution") {
      previousTimestamp = timestamp;
      continue;
    }

    if (previousTimestamp !== undefined && timestamp > previousTimestamp) {
      totalActiveMs += timestamp - previousTimestamp;
    }
    previousTimestamp = timestamp;
  }

  return totalActiveMs;
}

const activeMsCache = new WeakMap<object, { entryCount: number; lastEntryId: unknown; totalActiveMs: number }>();

function getSessionEntries(manager: SessionTimingManager): readonly unknown[] {
  if (typeof manager.getEntries === "function") {
    return manager.getEntries();
  }
  if (typeof manager.getBranch === "function") {
    return manager.getBranch();
  }
  return [];
}

/**
 * Reuse the computed duration until the session log gains an entry.
 * This avoids re-walking long transcripts on every footer render.
 */
export function computeLiveSessionTotalActiveMs(manager: SessionTimingManager | null | undefined): number {
  if (!manager) return 0;

  const entries = getSessionEntries(manager);
  const lastEntry = entries[entries.length - 1];
  const lastEntryId =
    typeof lastEntry === "object" && lastEntry !== null
      ? (lastEntry as SessionTimingEntry).id
      : undefined;

  const cached = activeMsCache.get(manager);
  if (cached && cached.entryCount === entries.length && cached.lastEntryId === lastEntryId) {
    return cached.totalActiveMs;
  }

  const totalActiveMs = computeSessionTotalActiveMs(entries);
  activeMsCache.set(manager, { entryCount: entries.length, lastEntryId, totalActiveMs });
  return totalActiveMs;
}
