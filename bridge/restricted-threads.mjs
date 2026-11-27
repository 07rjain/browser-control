import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

export const LEGACY_THREAD_ERROR =
  "This chat was created before Browser Control limited Codex's built-in tools, so it can no longer be continued.";

const MAX_RESTRICTED_THREADS = 2_000;

// Codex keeps a thread's original tool set when it is resumed, so only threads
// this companion started or forked under CODEX_THREAD_RESTRICTIONS may continue.
export function createRestrictedThreadRegistry(filePath) {
  const read = () => {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      const ids = (value) => Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
      return { threadIds: ids(parsed?.threadIds), compactPageRefs: ids(parsed?.compactPageRefs) };
    } catch {
      return { threadIds: [], compactPageRefs: [] };
    }
  };
  const has = (threadId) => typeof threadId === "string" && threadId.length > 0 && read().threadIds.includes(threadId);
  return {
    has,
    hasCompactPageRefs: (threadId) => read().compactPageRefs.includes(threadId),
    add(threadId, useCompactPageRefs = false) {
      if (typeof threadId !== "string" || threadId.length === 0) throw new Error("Codex returned an invalid thread ID.");
      const previous = read();
      const threadIds = [...previous.threadIds.filter((id) => id !== threadId), threadId].slice(-MAX_RESTRICTED_THREADS);
      const compactPageRefs = threadIds.filter((id) => id === threadId ? useCompactPageRefs : previous.compactPageRefs.includes(id));
      const temporaryPath = `${filePath}.tmp`;
      rmSync(temporaryPath, { force: true });
      writeFileSync(temporaryPath, JSON.stringify({ version: 1, threadIds, compactPageRefs }), { mode: 0o600 });
      renameSync(temporaryPath, filePath);
    },
    assertRestricted(threadId) {
      if (!has(threadId)) throw new Error(LEGACY_THREAD_ERROR);
    },
  };
}
