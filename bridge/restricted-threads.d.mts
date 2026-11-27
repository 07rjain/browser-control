export const LEGACY_THREAD_ERROR: string;

export interface RestrictedThreadRegistry {
  has(threadId: unknown): boolean;
  hasCompactPageRefs(threadId: unknown): boolean;
  add(threadId: string, useCompactPageRefs?: boolean): void;
  assertRestricted(threadId: unknown): void;
}

export function createRestrictedThreadRegistry(filePath: string): RestrictedThreadRegistry;
