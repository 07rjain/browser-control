import { afterEach, describe, expect, it, vi } from "vitest";
import { currentControlOrigin, executePageTool, PageControlPermissionRequiredError } from "../src/background/page-executor-host";
import { pageToolCallSchema } from "../src/shared/page-tools";

describe("task working-tab isolation", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("resolves a pinned working tab without querying the visible tab", async () => {
    const get = vi.fn(async () => ({ id: 12, url: "https://calendar.google.com/calendar", title: "Calendar", discarded: false }));
    const query = vi.fn();
    vi.stubGlobal("chrome", { tabs: { get, query } });

    await expect(currentControlOrigin(12)).resolves.toEqual({
      tabId: 12,
      origin: "https://calendar.google.com",
      originPattern: "https://calendar.google.com/*",
    });
    expect(get).toHaveBeenCalledWith(12);
    expect(query).not.toHaveBeenCalled();
  });

  it("refuses to fall back to the visible tab when no working tab is provided", async () => {
    const query = vi.fn(async () => [{ id: 99, url: "https://evil.example", discarded: false }]);
    vi.stubGlobal("chrome", { tabs: { query } });
    await expect(currentControlOrigin(undefined as unknown as number)).rejects.toThrow(/working tab/i);
    expect(query).not.toHaveBeenCalled();
  });

  it("reloads a discarded pinned tab before using it", async () => {
    const get = vi.fn()
      .mockResolvedValueOnce({ id: 12, url: "https://example.com", discarded: true })
      .mockResolvedValueOnce({ id: 12, url: "https://example.com", discarded: false });
    const reload = vi.fn(async () => undefined);
    vi.stubGlobal("chrome", { tabs: { get, reload } });

    await expect(currentControlOrigin(12)).resolves.toMatchObject({ tabId: 12, origin: "https://example.com" });
    expect(reload).toHaveBeenCalledWith(12);
  });

  it("waits for a pending navigation before resolving the working tab's origin", async () => {
    const get = vi.fn()
      .mockResolvedValueOnce({ id: 12, url: "https://old.example/", pendingUrl: "https://new.example/" })
      .mockResolvedValueOnce({ id: 12, url: "https://new.example/" });
    vi.stubGlobal("chrome", { tabs: { get } });
    await expect(currentControlOrigin(12)).resolves.toMatchObject({ tabId: 12, origin: "https://new.example" });
  });

  it.each([
    { stage: "revoked permission", pendingUrl: undefined, granted: false, expected: PageControlPermissionRequiredError },
    { stage: "another origin", pendingUrl: "https://other.example/", granted: true, expected: /changed origin while inspecting https:\/\/example\.com/ },
    { stage: "Chrome restriction", pendingUrl: undefined, granted: true, expected: /Chrome refused page access on https:\/\/example\.com.*grouping remain available/ },
  ])("identifies $stage after Chrome rejects injection", async ({ pendingUrl, granted, expected }) => {
    const get = vi.fn().mockResolvedValueOnce({ id: 12, url: "https://example.com/thread" })
      .mockResolvedValueOnce({ id: 12, url: "https://example.com/thread", pendingUrl });
    const contains = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(granted);
    const sendMessage = vi.fn(async () => { throw new Error("Could not establish connection. Receiving end does not exist."); });
    const denied = new Error("Cannot access contents of url \"https://example.com/thread?private=1\". Extension manifest must request permission to access this host.");
    const executeScript = vi.fn().mockRejectedValue(denied);
    vi.stubGlobal("chrome", { tabs: { get, sendMessage }, permissions: { contains }, scripting: { executeScript } });
    const call = pageToolCallSchema.parse({
      requestId: 1, threadId: "thread-1", turnId: "turn-1", callId: "call-inspect",
      namespace: "page", tool: "inspect", arguments: {},
    });
    const error = await executePageTool(call, 12).catch((cause: unknown) => cause);
    expect(() => { throw error; }).toThrow(expected);
    expect(String(error)).not.toContain("private=1");
    expect(executeScript).toHaveBeenCalledTimes(1);
  });

  it("rejects an element reference from a different tab", async () => {
    const call = pageToolCallSchema.parse({
      requestId: 1,
      threadId: "thread-1",
      turnId: "turn-1",
      callId: "call-fill",
      namespace: "page",
      tool: "fill",
      arguments: {
        idempotencyKey: "fill-00000001",
        ref: { id: "e1", snapshotId: "snapshot-1", tabId: 12, origin: "https://example.com" },
        value: "hello",
        mode: "replace",
      },
    });

    await expect(executePageTool(call, 99)).rejects.toThrow(/working tab/i);
  });

  it("preserves readable text and its limit flag while binding control refs to the working tab", async () => {
    const sendMessage = vi.fn(async (_tabId: number, message: { action: string }) => ({
      ok: true,
      data: message.action === "PING" ? { origin: "https://example.com" } : {
        origin: "https://example.com", snapshotId: "snapshot-1", readableText: "Opening thread post",
        textTruncated: true, truncated: false, elements: [{ refId: "e1", label: "Reply" }],
      },
    }));
    vi.stubGlobal("chrome", {
      tabs: { get: vi.fn(async () => ({ id: 12, url: "https://example.com/thread" })), sendMessage },
      permissions: { contains: vi.fn(async () => true) },
    });
    const call = pageToolCallSchema.parse({
      requestId: 1, threadId: "thread-1", turnId: "turn-1", callId: "call-inspect",
      namespace: "page", tool: "inspect", arguments: { idempotencyKey: "inspect-00000001" },
    });
    await expect(executePageTool(call, 12)).resolves.toMatchObject({
      readableText: "Opening thread post", textTruncated: true, truncated: false, tabId: 12,
      elements: [{ label: "Reply", ref: { id: "e1", snapshotId: "snapshot-1", tabId: 12, origin: "https://example.com" } }],
    });
    expect(sendMessage).toHaveBeenLastCalledWith(12, { type: "CODEX_PAGE_EXECUTOR", action: "INSPECT" });
  });
});
