// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_REVIEW_SYSTEM_PROMPT } from "../src/shared/auto-review";
import { DEFAULT_CHAT_SYSTEM_PROMPT } from "../src/shared/chat-settings";
import { conversationSnapshotSchema } from "../src/shared/conversation-state";
import App from "../src/sidepanel/App";
import type { SidebarEvent } from "../src/shared/protocol";

const page = { title: "Disposable page", url: "https://example.com/", origin: "https://example.com", readableText: "Public test page", selectedText: "", truncated: false };
const listeners = new Set<(message: SidebarEvent, sender: chrome.runtime.MessageSender) => void>();
let stored: Record<string, unknown>;
let capture: () => Promise<unknown>;
let requests: Array<Record<string, unknown>>;
let restoredNotice: unknown;
let reviewerAvailable: boolean;
let reviewerCodexVersion: string;
let supportsFastMode: boolean;
let chatPrompt: string;
let chatSettingsError: string | null;
let readAccount: () => Promise<unknown>;
let sendChat: () => Promise<unknown>;
let interruptChat: () => Promise<unknown>;
let logOut: () => Promise<unknown>;
let logIn: () => Promise<unknown>;
const revokedSession = "Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.";

beforeEach(() => {
  stored = {}; requests = []; restoredNotice = null; reviewerAvailable = true;
  reviewerCodexVersion = "0.166.0";
  supportsFastMode = false;
  chatPrompt = DEFAULT_CHAT_SYSTEM_PROMPT; chatSettingsError = null;
  capture = async () => page;
  readAccount = async () => ({ account: { type: "chatgpt", email: null, planType: "test" } });
  sendChat = async () => ({ turnId: "turn-teach" });
  interruptChat = async () => ({});
  logOut = async () => ({});
  logIn = async () => ({ type: "chatgpt", loginId: "login-test", authUrl: "https://auth.openai.com/authorize?fixture=test" });
  listeners.clear();
  vi.stubGlobal("chrome", {
    runtime: {
      id: "sidebar-test",
      getPlatformInfo: async () => ({ os: "mac" }),
      onMessage: { addListener: (listener: typeof listeners extends Set<infer T> ? T : never) => listeners.add(listener), removeListener: (listener: typeof listeners extends Set<infer T> ? T : never) => listeners.delete(listener) },
      sendMessage: vi.fn(async (request: Record<string, unknown>) => {
        requests.push(request);
        let data: unknown = {};
        switch (request.type) {
          case "EXTENSION_UPDATE_READ": data = { currentVersion: "0.3.9", availableVersion: null, storeManaged: true }; break;
          case "ACCOUNT_READ": data = await readAccount(); break;
          case "AUTH_LOGOUT": data = await logOut(); break;
          case "AUTH_LOGIN": data = await logIn(); break;
          case "AUTO_REVIEW_READ": {
            const reason = reviewerCodexVersion === "0.169.0"
              ? "Auto review is unavailable for Codex CLI 0.169.0. Use Ask every time."
              : `Auto review could not verify Codex CLI ${reviewerCodexVersion} in its local compatibility check.`;
            data = { version: 2, available: reviewerAvailable, configurableModel: true, editableSystemPrompt: true, codexVersion: reviewerCodexVersion, ...(reviewerAvailable ? {} : { reason }) };
            break;
          }
          case "CHAT_SETTINGS_READ": data = { version: 1, systemPrompt: chatPrompt }; break;
          case "CHAT_SETTINGS_WRITE": {
            if (chatSettingsError) return { ok: false, error: chatSettingsError };
            chatPrompt = (request.settings as { systemPrompt: string }).systemPrompt;
            data = { version: 1, systemPrompt: chatPrompt }; break;
          }
          case "MODELS_READ": data = { models: [{ id: "alpha", name: "Alpha", isDefault: true, supportsFastMode }, { id: "beta", name: "Beta", isDefault: false }] }; break;
          case "MEMORY_READ": data = { version: 1, identity: null, revision: 0, enabled: false, records: [] }; break;
          case "RECORDING_READ": data = { status: "idle" }; break;
          case "RECORDING_START": data = { status: "recording", name: "Taught skill", description: request.description, notes: "", notice: "", steps: [], pendingOrigin: "", pendingOriginPattern: "", preview: "", previewError: "", truncated: false }; break;
          case "CHAT_START": case "CHAT_RESUME": data = { threadId: "thread-teach", model: "alpha" }; break;
          case "CHAT_SEND": data = await sendChat(); break;
          case "CHAT_INTERRUPT": {
            try { data = await interruptChat(); } catch (error) { return { ok: false, error: String(error) }; }
            break;
          }
          case "SKILLS_LIST": data = { skills: [] }; break;
          case "BROWSER_STATE_READ": data = { activities: [], prompts: [], completionNotice: restoredNotice }; break;
          case "PAGE_ATTACH": data = await capture(); break;
        }
        return { ok: true, data };
      }),
    },
    permissions: { contains: async () => false, remove: vi.fn(async () => true), request: vi.fn(async () => true) },
    storage: { local: {
      get: async () => ({ ...stored }),
      set: async (data: Record<string, unknown>) => Object.assign(stored, data),
      remove: async (key: string) => { delete stored[key]; },
    } },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: () => undefined });
  // jsdom does not implement dialog.showModal/close; native focus and inertness are browser checks.
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function(this: HTMLDialogElement) { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function(this: HTMLDialogElement) { this.open = false; } });
});

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function ready() {
  render(<App />);
  await screen.findByRole("button", { name: "Attach the current page" });
}

async function enableAutoReview() {
  // A real browser cannot select this option until the companion capability
  // check completes. fireEvent otherwise bypasses the disabled option.
  await vi.waitFor(() => expect((screen.getByRole("option", { name: "Auto review" }) as HTMLOptionElement).disabled).toBe(false));
  await act(async () => fireEvent.change(screen.getByRole("combobox", { name: "Agent permission" }), { target: { value: "auto" } }));
}

function emit(event: string, data: unknown) {
  for (const listener of listeners) listener({ source: "codex-sidebar-background", event, data } as SidebarEvent, { id: "sidebar-test" });
}

describe("sidebar interactions", () => {
  it("recovers a revoked account through explicit logout and login, retaining data without replaying a chat", async () => {
    stored.codexSidebarState = { threadId: "saved-thread", currentConversationId: "saved-chat", messages: [{ id: "saved-user", role: "user", text: "Keep my saved conversation" }], theme: "light", selectedModel: "" };
    stored.codexSidebarAutoReview = { enabled: false, model: "my-reviewer", systemPrompt: "Keep my settings" };
    const preferences = structuredClone(stored.codexSidebarAutoReview);
    readAccount = async () => { throw new Error(revokedSession); };
    render(<App />);
    const reconnect = await screen.findByRole("button", { name: "Sign in again" });
    expect(screen.getByRole("alert").textContent).toBe(revokedSession);
    expect(screen.getByText("Companion connected")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry connection" })).toBeNull();
    expect(requests.some((request) => request.type === "AUTH_LOGOUT")).toBe(false);
    logOut = async () => { emit("auth.updated", {}); return {}; };
    await act(async () => fireEvent.click(reconnect));
    expect(requests.filter((request) => ["AUTH_LOGOUT", "AUTH_LOGIN", "OPEN_EXTERNAL"].includes(String(request.type))).map((request) => request.type)).toEqual(["AUTH_LOGOUT", "AUTH_LOGIN", "OPEN_EXTERNAL"]);
    expect(screen.getByText("Finish signing in with ChatGPT")).toBeTruthy();
    readAccount = async () => ({ account: { type: "chatgpt", email: null, planType: "test" } });
    await act(async () => emit("auth.updated", {}));
    expect(screen.queryByRole("button", { name: "Attach the current page" })).toBeNull();
    await act(async () => emit("auth.loginCompleted", { loginId: "login-test", success: true }));
    await screen.findByRole("button", { name: "Attach the current page" });
    expect(screen.getByText("Keep my saved conversation")).toBeTruthy();
    expect(stored.codexSidebarAutoReview).toEqual(preferences);
    expect(requests.some((request) => ["DELETE_ALL_LOCAL_DATA", "CHAT_SEND"].includes(String(request.type)))).toBe(false);
  });

  it.each(["request", "notification", "completion"])("shows sign-in recovery for revoked-session chat failures via %s", async (source) => {
    await ready();
    if (source === "request") sendChat = async () => { throw new Error(revokedSession); };
    fireEvent.change(screen.getByRole("textbox", { name: "Message Browser Control" }), { target: { value: "Keep this failed request for me" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
    act(() => {
      if (source === "notification") emit("chat.error", { turnId: "turn-teach", error: { message: revokedSession }, willRetry: false });
      if (source === "completion") emit("chat.turnCompleted", { turn: { id: "turn-teach", status: "failed", error: { message: revokedSession } } });
    });
    await screen.findByRole("button", { name: "Sign in again" });
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(requests.filter((request) => request.type === "CHAT_SEND")).toHaveLength(1);
    expect(requests.some((request) => request.type === "AUTH_LOGOUT")).toBe(false);
  });

  it("keeps recovery retryable when logout or login fails, and allows canceling login", async () => {
    readAccount = async () => { throw new Error(revokedSession); };
    render(<App />);
    logOut = async () => { throw new Error("The companion disconnected during logout."); };
    const reconnect = await screen.findByRole("button", { name: "Sign in again" });
    await act(async () => fireEvent.click(reconnect));
    expect(screen.getByRole("alert").textContent).toContain("disconnected during logout");
    expect(requests.some((request) => request.type === "AUTH_LOGIN")).toBe(false);
    logOut = async () => ({});
    logIn = async () => { throw new Error("Could not start login."); };
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign in again" })));
    expect(screen.getByRole("alert").textContent).toBe("Could not start login.");
    logIn = async () => ({ type: "chatgpt", loginId: "login-test", authUrl: "https://auth.openai.com/authorize?fixture=test" });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign in again" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })));
    expect(requests).toContainEqual(expect.objectContaining({ type: "AUTH_CANCEL", loginId: "login-test" }));
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeTruthy();
  });

  it("does not allow a late account read to restore a revoked session", async () => {
    await ready();
    let finish: (value: unknown) => void = () => {};
    readAccount = () => new Promise((resolve) => { finish = resolve; });
    await act(async () => emit("auth.updated", {}));
    act(() => emit("chat.error", { error: { message: revokedSession } }));
    await screen.findByRole("button", { name: "Sign in again" });
    await act(async () => finish({ account: { type: "chatgpt", email: null, planType: "test" } }));
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Attach the current page" })).toBeNull();
  });

  it("prevents duplicate recovery starts and ignores completed logins after cancellation", async () => {
    readAccount = async () => { throw new Error(revokedSession); };
    let finishLogout: () => void = () => {};
    logOut = () => new Promise((resolve) => { finishLogout = () => resolve({}); });
    render(<App />);
    const reconnect = await screen.findByRole("button", { name: "Sign in again" });
    await act(async () => { fireEvent.click(reconnect); fireEvent.click(reconnect); });
    expect((screen.getByRole("button", { name: "Opening sign-in…" }) as HTMLButtonElement).disabled).toBe(true);
    expect(requests.filter((request) => request.type === "AUTH_LOGOUT")).toHaveLength(1);
    await act(async () => finishLogout());
    expect(requests.filter((request) => request.type === "AUTH_LOGIN")).toHaveLength(1);
    act(() => emit("auth.loginCompleted", { loginId: "other-login", success: true }));
    expect(screen.getByText("Finish signing in with ChatGPT")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })));
    readAccount = async () => ({ account: { type: "chatgpt", email: null, planType: "test" } });
    await act(async () => emit("auth.loginCompleted", { loginId: "login-test", success: true }));
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Attach the current page" })).toBeNull();
  });

  it("shows a failed login completion and lets the user try again", async () => {
    readAccount = async () => { throw new Error(revokedSession); };
    render(<App />);
    const reconnect = await screen.findByRole("button", { name: "Sign in again" });
    await act(async () => fireEvent.click(reconnect));
    act(() => emit("auth.loginCompleted", { loginId: "login-test", success: false, error: "Login expired. Try again." }));
    expect(screen.getByRole("alert").textContent).toBe("Login expired. Try again.");
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeTruthy();
  });

  it("does not revive an old send when its acceptance arrives after reauthentication", async () => {
    await ready();
    let finishSend: (value: unknown) => void = () => {};
    sendChat = () => new Promise((resolve) => { finishSend = resolve; });
    fireEvent.change(screen.getByRole("textbox", { name: "Message Browser Control" }), { target: { value: "A request that lost its session" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
    act(() => emit("bridge.error", { message: revokedSession }));
    const reconnect = await screen.findByRole("button", { name: "Sign in again" });
    await act(async () => fireEvent.click(reconnect));
    await act(async () => emit("auth.loginCompleted", { loginId: "login-test", success: true }));
    await screen.findByRole("button", { name: "Attach the current page" });
    await act(async () => finishSend({ turnId: "late-old-turn" }));
    expect(screen.queryByRole("button", { name: "Stop response" })).toBeNull();
    expect(requests.filter((request) => request.type === "CHAT_SEND")).toHaveLength(1);
  });

  it("does not infer a teaching offer from failure statuses or assistant prose", async () => {
    await ready();
    fireEvent.change(screen.getByRole("textbox", { name: "Message Browser Control" }), { target: { value: "Arrange the example board" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
    act(() => {
      emit("chat.delta", { turnId: "turn-teach", delta: "I could not finish. You can teach me a skill." });
      emit("tool.status", { threadId: "thread-teach", turnId: "turn-teach", callId: "failed-action", namespace: "page", tool: "click", status: "failed" });
      emit("chat.turnCompleted", { turn: { id: "turn-teach", status: "failed" } });
    });
    expect(screen.queryByRole("button", { name: "Record skill" })).toBeNull();
  });

  it("offers recording separately from Copy and Fork, and keeps it available after canceling the prefilled form", async () => {
    await ready();
    expect(screen.queryByRole("button", { name: "Record skill" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Message Browser Control" }), { target: { value: "Arrange the example board" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
    const offer = { threadId: "thread-teach", turnId: "turn-teach", callId: "offer-1", reason: "A demonstration of this board workflow would help.", description: "Arrange the example board from the user's request." };
    act(() => {
      emit("tool.status", { threadId: "thread-teach", turnId: "turn-teach", callId: "inspect-1", namespace: "page", tool: "inspect", status: "failed" });
      emit("chat.delta", { turnId: "turn-teach", delta: "I could not finish this workflow." });
      emit("skill.recordingOffered", { ...offer, threadId: "other-thread" });
      emit("skill.recordingOffered", { ...offer, turnId: "old-turn" });
      emit("skill.recordingOffered", { ...offer, description: 123 });
    });
    expect(screen.queryByRole("button", { name: "Record skill" })).toBeNull();
    act(() => {
      emit("skill.recordingOffered", offer);
      emit("skill.recordingOffered", { ...offer, callId: "offer-duplicate", reason: "Duplicate offer" });
    });
    expect(screen.queryByRole("button", { name: "Record skill" })).toBeNull();
    act(() => {
      emit("tool.status", { threadId: "thread-teach", turnId: "turn-teach", callId: "inspect-2", namespace: "page", tool: "inspect", status: "succeeded" });
      emit("chat.turnCompleted", { turn: { id: "turn-teach", status: "completed" } });
    });
    const actions = screen.getByLabelText("Response actions");
    expect(within(actions).queryByRole("button", { name: "Record skill" })).toBeNull();
    expect(within(actions).getByRole("button", { name: /Copy/ })).toBeTruthy();
    expect(within(actions).getByRole("button", { name: /Fork/ })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Record skill" })).toHaveLength(1);
    expect(screen.queryByText(/Task complete —/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Record skill" }));
    expect((screen.getByRole("textbox", { name: "When should the agent use this skill?" }) as HTMLTextAreaElement).value).toBe(offer.description);
    expect(requests.some((request) => request.type === "RECORDING_START")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("textbox", { name: "When should the agent use this skill?" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Record skill" }));
    expect((screen.getByRole("textbox", { name: "When should the agent use this skill?" }) as HTMLTextAreaElement).value).toBe(offer.description);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start recording" })));
    expect(requests.filter((request) => request.type === "RECORDING_START")).toEqual([expect.objectContaining({ description: offer.description })]);
    expect((screen.getByRole("button", { name: "Record skill" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("opens an undescribed recording request in a blank form and waits for the user's workflow", async () => {
    await ready();
    fireEvent.change(screen.getByRole("textbox", { name: "Message Browser Control" }), { target: { value: "Help me record a skill" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
    act(() => {
      emit("skill.recordingOffered", { threadId: "thread-teach", turnId: "turn-teach", callId: "requested-offer", reason: "Record your browser workflow, then review and save it.", description: "" });
      emit("chat.delta", { turnId: "turn-teach", delta: "Click Record skill below and describe the workflow in the form." });
      emit("chat.turnCompleted", { turn: { id: "turn-teach", status: "completed" } });
    });
    fireEvent.click(screen.getByRole("button", { name: "Record skill" }));
    const description = screen.getByRole("textbox", { name: "When should the agent use this skill?" }) as HTMLTextAreaElement;
    expect(description.value).toBe("");
    expect((screen.getByRole("button", { name: "Start recording" }) as HTMLButtonElement).disabled).toBe(true);
    expect(requests.some((request) => request.type === "RECORDING_START")).toBe(false);
    fireEvent.change(description, { target: { value: "Arrange the example board." } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start recording" })));
    expect(requests.filter((request) => request.type === "RECORDING_START")).toEqual([expect.objectContaining({ description: "Arrange the example board." })]);
  });

  it("keeps an offer-only response, dismisses it, and ignores later duplicate or canceled offers", async () => {
    await ready();
    fireEvent.change(screen.getByRole("textbox", { name: "Message Browser Control" }), { target: { value: "Show how the board works" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
    const offer = { threadId: "thread-teach", turnId: "turn-teach", callId: "offer-1", reason: "Please demonstrate the board workflow.", description: "Work with the example board." };
    act(() => { emit("skill.recordingOffered", offer); emit("chat.turnCompleted", { turn: { id: "turn-teach", status: "completed" } }); });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss recording offer" }));
    act(() => emit("skill.recordingOffered", offer));
    expect(screen.queryByRole("button", { name: "Record skill" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Message Browser Control" }), { target: { value: "Try a different arrangement" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
    act(() => emit("skill.recordingOffered", offer));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop response" })));
    act(() => { emit("skill.recordingOffered", offer); emit("chat.turnCompleted", { turn: { id: "turn-teach", status: "interrupted" } }); });
    expect(screen.queryByRole("button", { name: "Record skill" })).toBeNull();
    expect(requests.some((request) => request.type === "RECORDING_START")).toBe(false);
  });
  it("distinguishes a workspace timeout from a missing companion and reconnects without a new login", async () => {
    readAccount = async () => { throw new Error("workspace routing discovery timed out"); };
    render(<App />);
    const retry = await screen.findByRole("button", { name: "Retry connection" });
    expect(screen.getByRole("alert").textContent).toMatch(/ChatGPT workspace.*connection.*VPN.*proxy/);
    expect(screen.getByText("Companion connected")).toBeTruthy();
    expect(screen.queryByText(/Not responding/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Install or update companion" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign in with ChatGPT" })).toBeNull();
    let finish: (value: unknown) => void = () => {};
    readAccount = () => new Promise((resolve) => { finish = resolve; });
    await act(async () => fireEvent.click(retry));
    expect((screen.getByRole("button", { name: "Connecting…" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Retry connection" })).toBeNull();
    await act(async () => finish({ account: { type: "chatgpt", email: null, planType: "test" } }));
    await screen.findByRole("button", { name: "Attach the current page" });
    expect(requests.some((request) => ["AUTH_LOGIN", "AUTH_LOGOUT", "DELETE_ALL_LOCAL_DATA", "CHAT_SEND"].includes(String(request.type)))).toBe(false);
  });

  it("keeps the disconnect reason and ignores a late account result", async () => {
    await ready();
    let finish: (value: unknown) => void = () => {};
    readAccount = () => new Promise((resolve) => { finish = resolve; });
    await act(async () => emit("auth.updated", {}));
    await act(async () => emit("bridge.status", { connected: false, error: "Native host has exited." }));
    await screen.findByRole("button", { name: "Retry connection" });
    expect(screen.getByRole("alert").textContent).toContain("Native host has exited.");
    await act(async () => finish({ account: { type: "chatgpt", email: null, planType: "test" } }));
    expect(screen.getByRole("button", { name: "Retry connection" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Attach the current page" })).toBeNull();
  });
  it("shows one settings section at a time, keeps drafts across sections, and supports keyboard navigation and dismissal", async () => {
    await ready(); fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    const settings = screen.getByRole("dialog", { name: "Settings" });
    expect(within(settings).getByRole("tabpanel", { name: "General" })).toBeTruthy();
    expect(within(settings).getByRole("combobox", { name: "Theme" })).toBeTruthy();
    expect(within(settings).queryByRole("combobox", { name: "Agent permission" })).toBeNull();
    expect(within(settings).queryByRole("group", { name: "Models in composer" })).toBeNull();
    expect(within(settings).queryByRole("button", { name: /Delete all Browser Control data/ })).toBeNull();
    fireEvent.click(within(settings).getByRole("tab", { name: "Agent" }));
    expect(within(settings).getByText("Auto review settings").closest("details")?.open).toBe(false);
    fireEvent.click(within(settings).getByText("Main chat system prompt"));
    const prompt = await within(settings).findByRole("textbox", { name: "Main system prompt" }) as HTMLTextAreaElement;
    await vi.waitFor(() => expect(prompt.disabled).toBe(false));
    fireEvent.change(prompt, { target: { value: "Keep my unsaved instructions." } });
    const models = within(settings).getByRole("tab", { name: "Models" });
    fireEvent.click(models);
    expect(within(settings).getByRole("group", { name: "Models in composer" })).toBeTruthy();
    fireEvent.keyDown(models, { key: "ArrowRight" });
    expect(within(settings).getByRole("tab", { name: "Agent" }).getAttribute("aria-selected")).toBe("true");
    expect(within(settings).getByRole("textbox", { name: "Main system prompt" })).toBe(prompt);
    expect(prompt.value).toBe("Keep my unsaved instructions.");
    fireEvent.keyDown(within(settings).getByRole("tab", { name: "Agent" }), { key: "End" });
    expect(within(settings).getByRole("button", { name: /Delete all Browser Control data/ })).toBeTruthy();
    fireEvent(settings, new Event("cancel", { cancelable: true, bubbles: true }));
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open settings" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("loads, edits, saves and resets the main prompt independently of reviewer settings", async () => {
    await ready(); fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    fireEvent.click(screen.getByRole("tab", { name: "Agent" }));
    fireEvent.click(screen.getByText("Main chat system prompt"));
    const prompt = await screen.findByRole("textbox", { name: "Main system prompt" }) as HTMLTextAreaElement;
    await vi.waitFor(() => expect(prompt.disabled).toBe(false));
    expect(prompt.value).toBe(DEFAULT_CHAT_SYSTEM_PROMPT);
    const custom = "  Use concise replies.\nExplain browser results clearly.  ";
    fireEvent.change(prompt, { target: { value: custom } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save main prompt" })));
    expect(requests).toContainEqual(expect.objectContaining({ type: "CHAT_SETTINGS_WRITE", settings: { version: 1, systemPrompt: custom } }));
    expect(screen.getByText(/Main system prompt saved/)).toBeTruthy();
    expect(stored.codexSidebarAutoReview).toBeUndefined();
    cleanup(); await ready(); fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    fireEvent.click(screen.getByRole("tab", { name: "Agent" }));
    fireEvent.click(screen.getByText("Main chat system prompt"));
    const restored = await screen.findByRole("textbox", { name: "Main system prompt" }) as HTMLTextAreaElement;
    await vi.waitFor(() => expect(restored.value).toBe(custom));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Reset main prompt to default" })));
    expect(restored.value).toBe(DEFAULT_CHAT_SYSTEM_PROMPT);
    expect(requests.findLast((request) => request.type === "CHAT_SETTINGS_WRITE")).toMatchObject({ settings: { version: 1, systemPrompt: DEFAULT_CHAT_SYSTEM_PROMPT } });
  });

  it("rejects invalid main prompts and retains the draft when saving fails", async () => {
    await ready(); fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    fireEvent.click(screen.getByRole("tab", { name: "Agent" }));
    fireEvent.click(screen.getByText("Main chat system prompt"));
    const prompt = await screen.findByRole("textbox", { name: "Main system prompt" }) as HTMLTextAreaElement;
    await vi.waitFor(() => expect(prompt.disabled).toBe(false));
    for (const value of ["  ", "x".repeat(12001), "bad\0prompt"]) {
      fireEvent.change(prompt, { target: { value } });
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save main prompt" })));
      expect(screen.getByRole("alert").textContent).toMatch(/non-empty main system prompt/);
    }
    expect(requests.filter((request) => request.type === "CHAT_SETTINGS_WRITE")).toHaveLength(0);
    chatSettingsError = "Unable to write local settings.";
    fireEvent.change(prompt, { target: { value: "Keep this draft." } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save main prompt" })));
    expect(screen.getByRole("alert").textContent).toBe(chatSettingsError);
    expect(prompt.value).toBe("Keep this draft.");
    expect(chatPrompt).toBe(DEFAULT_CHAT_SYSTEM_PROMPT);
  });

  it("opts into Auto review with legacy Ask storage and an independent Luna model", async () => {
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    fireEvent.click(screen.getByRole("tab", { name: "Agent" }));
    const select = screen.getByRole("combobox", { name: "Agent permission" });
    await enableAutoReview();
    expect(stored.codexSidebarBrowserPermissionMode).toBe("ask");
    expect(stored.codexSidebarAutoReview).toEqual({ version: 2, enabled: true, model: "gpt-6-luna", systemPrompt: DEFAULT_REVIEW_SYSTEM_PROMPT });
    fireEvent.click(screen.getByText("Auto review settings"));
    expect((screen.getByRole("combobox", { name: "Reviewer model" }) as HTMLSelectElement).value).toBe("gpt-6-luna");
    expect(chrome.permissions.remove).toHaveBeenCalledWith({ origins: ["http://*/*", "https://*/*"] });
    await act(async () => fireEvent.change(select, { target: { value: "ask" } }));
    expect(stored.codexSidebarAutoReview).toMatchObject({ enabled: false });
    expect(screen.getByRole("combobox", { name: "Reviewer model" })).toBeTruthy();
  });

  it("lets the user choose a hidden composer model and save/reset an independent reviewer prompt", async () => {
    stored.codexSidebarVisibleModels = ["alpha"];
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    fireEvent.click(screen.getByRole("tab", { name: "Agent" }));
    const permission = screen.getByRole("combobox", { name: "Agent permission" });
    await enableAutoReview();
    fireEvent.click(screen.getByText("Auto review settings"));
    const model = screen.getByRole("combobox", { name: "Reviewer model" });
    expect(within(model).getByRole("option", { name: "Beta" })).toBeTruthy();
    const prompt = screen.getByRole("textbox", { name: "Reviewer system prompt" });
    expect((prompt as HTMLTextAreaElement).value).toBe(DEFAULT_REVIEW_SYSTEM_PROMPT);
    const custom = "Approve only explicitly requested benign searches. Ask me for every other action.";
    fireEvent.change(prompt, { target: { value: custom } });
    await act(async () => fireEvent.change(model, { target: { value: "beta" } }));
    expect((prompt as HTMLTextAreaElement).value).toBe(custom);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save prompt" })));
    expect(stored.codexSidebarAutoReview).toMatchObject({ version: 2, model: "beta", systemPrompt: custom, enabled: true });
    await act(async () => fireEvent.change(permission, { target: { value: "ask" } }));
    await act(async () => fireEvent.change(permission, { target: { value: "auto" } }));
    expect(stored.codexSidebarAutoReview).toMatchObject({ model: "beta", systemPrompt: custom });
    cleanup(); await ready();
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    fireEvent.click(screen.getByRole("tab", { name: "Agent" }));
    fireEvent.click(screen.getByText("Auto review settings"));
    expect((screen.getByRole("combobox", { name: "Reviewer model" }) as HTMLSelectElement).value).toBe("beta");
    expect((screen.getByRole("textbox", { name: "Reviewer system prompt" }) as HTMLTextAreaElement).value).toBe(custom);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Reset prompt to default" })));
    expect(stored.codexSidebarAutoReview).toMatchObject({ model: "beta", systemPrompt: DEFAULT_REVIEW_SYSTEM_PROMPT });
  });

  it("rejects an empty prompt while retaining the saved prompt", async () => {
    await ready(); fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    fireEvent.click(screen.getByRole("tab", { name: "Agent" }));
    await enableAutoReview();
    fireEvent.click(screen.getByText("Auto review settings"));
    fireEvent.change(screen.getByRole("textbox", { name: "Reviewer system prompt" }), { target: { value: "  " } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save prompt" })));
    expect(screen.getByRole("alert").textContent).toMatch(/non-empty system prompt/);
    expect(stored.codexSidebarAutoReview).toMatchObject({ systemPrompt: DEFAULT_REVIEW_SYSTEM_PROMPT });
  });

  it("keeps Auto review visible but disabled and shows the companion's version reason", async () => {
    reviewerAvailable = false;
    await ready(); fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    fireEvent.click(screen.getByRole("tab", { name: "Agent" }));
    const option = screen.getByRole("option", { name: "Auto review" }) as HTMLOptionElement;
    expect(option.disabled).toBe(true);
    expect(await screen.findByText(/Auto review could not verify Codex CLI 0\.166\.0/)).toBeTruthy();
  });

  it("diagnoses the old companion's 0.169.0 refusal and rechecks without changing permission", async () => {
    reviewerAvailable = false;
    reviewerCodexVersion = "0.169.0";
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    fireEvent.click(screen.getByRole("tab", { name: "Agent" }));
    expect(await screen.findByText(/Codex CLI 0\.169\.0 is supported/)).toBeTruthy();
    const option = screen.getByRole("option", { name: "Auto review" }) as HTMLOptionElement;
    expect(option.disabled).toBe(true);
    expect((screen.getByRole("combobox", { name: "Agent permission" }) as HTMLSelectElement).value).toBe("full");
    reviewerAvailable = true;
    fireEvent.click(screen.getByRole("button", { name: "Check support again" }));
    await vi.waitFor(() => expect(option.disabled).toBe(false));
    expect(requests).toContainEqual(expect.objectContaining({ type: "AUTO_REVIEW_READ", retry: true }));
    expect((screen.getByRole("combobox", { name: "Agent permission" }) as HTMLSelectElement).value).toBe("full");
    expect(chrome.permissions.remove).not.toHaveBeenCalled();
    expect(chrome.permissions.request).not.toHaveBeenCalled();
  });

  it("updates the same activity row through review and preserves approval attribution", async () => {
    await ready();
    const call = { callId: "review", namespace: "page", tool: "submit", turnId: "review-turn", threadId: "thread" };
    act(() => { emit("chat.delta", { turnId: "review-turn", delta: "Searching" }); emit("tool.status", { ...call, status: "reviewing", review: { model: "gpt-6-luna", status: "reviewing", reason: "Reviewing the proposed action." } }); });
    const row = screen.getByText("Browser · page.submit").closest("li")!;
    expect(within(row).getByText(/gpt-6-luna/)).toBeTruthy();
    act(() => emit("tool.status", { ...call, status: "running", review: { model: "gpt-6-luna", status: "approved", source: "reviewer", reason: "Approved a verified low-risk action." } }));
    act(() => emit("tool.status", { ...call, status: "succeeded" }));
    expect(screen.getByText("Browser · page.submit").closest("li")).toBe(row);
    expect(within(row).getByText(/Approved a verified low-risk action/)).toBeTruthy();
  });

  it("toggles page attachment repeatedly and discards a capture completed after detach", async () => {
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Attach the current page" }));
    await screen.findByRole("button", { name: "Detach the current page" });
    fireEvent.click(screen.getByRole("button", { name: "Detach the current page" }));
    expect(screen.queryByRole("button", { name: "Remove page attachment" })).toBeNull();
    let finish!: (value: unknown) => void;
    capture = () => new Promise((resolve) => { finish = resolve; });
    fireEvent.click(screen.getByRole("button", { name: "Attach the current page" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel page attachment" }));
    await act(async () => finish(page));
    expect(screen.queryByRole("button", { name: "Remove page attachment" })).toBeNull();
    capture = async () => page;
    fireEvent.click(screen.getByRole("button", { name: "Attach the current page" }));
    await screen.findByRole("button", { name: "Detach the current page" });
  });

  it("shows a sent page on its message and restores only its display metadata", async () => {
    capture = async () => ({ ...page, url: "https://example.com/private-path", selectedText: "Selected test text" });
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Attach the current page" }));
    await screen.findByRole("button", { name: "Detach the current page" });
    fireEvent.change(screen.getByRole("textbox", { name: "Message Browser Control" }), { target: { value: "Summarize this page" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
    const sentMessage = screen.getByText("Summarize this page").closest("article")!;
    const attachedPage = within(sentMessage).getByRole("group", { name: "Attached page" });
    expect(within(attachedPage).getByText(page.title)).toBeTruthy();
    expect(within(attachedPage).getByText(page.origin)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove page attachment" })).toBeNull();
    expect(requests.find((request) => request.type === "CHAT_SEND")?.pageContext).toMatchObject({
      readableText: page.readableText, selectedText: "Selected test text",
    });

    await vi.waitFor(() => {
      expect(requests.findLast((request) => request.type === "CONVERSATION_SAVE")?.snapshot).toMatchObject({
        threadId: "thread-teach",
        messages: [expect.objectContaining({ pageAttachment: { title: page.title, origin: page.origin } }), expect.anything()],
      });
    });
    const saved = conversationSnapshotSchema.parse(requests.findLast((request) => request.type === "CONVERSATION_SAVE")?.snapshot);
    expect(JSON.stringify(saved)).not.toMatch(/Selected test text|Public test page|private-path/);
    stored.codexSidebarState = saved;
    cleanup();
    await ready();
    const restored = screen.getByText("Summarize this page").closest("article")!;
    expect(within(restored).getByRole("group", { name: "Attached page" })).toBeTruthy();
  });

  it("persists visible models and shows only enabled choices, keeping one selectable", async () => {
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    fireEvent.click(screen.getByRole("tab", { name: "Models" }));
    const settings = screen.getByRole("group", { name: "Models in composer" });
    await within(settings).findByRole("checkbox", { name: "Beta" });
    fireEvent.click(within(settings).getByRole("checkbox", { name: "Beta" }));
    fireEvent.click(within(settings).getByRole("checkbox", { name: "Default for browser tools" }));
    expect((within(settings).getByRole("checkbox", { name: "Alpha" }) as HTMLInputElement).disabled).toBe(true);
    expect(stored.codexSidebarVisibleModels).toEqual(["alpha"]);
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Model, Alpha" }));
    expect(within(screen.getByRole("listbox", { name: "Models" })).getAllByRole("option").map((option) => option.textContent)).toEqual(["Alpha · Default"]);
    cleanup();
    await ready();
    // Account readiness precedes the separate model catalog response.
    fireEvent.click(await screen.findByRole("button", { name: "Model, Alpha" }));
    expect(screen.queryByRole("option", { name: "Beta" })).toBeNull();
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });

  it("uses Standard by default and sends the saved Fast preference only for supported models", async () => {
    supportsFastMode = true;
    await ready();
    const fast = await screen.findByRole("button", { name: "Fast mode" });
    expect(fast.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(fast);
    expect(fast.getAttribute("aria-pressed")).toBe("true");
    expect(stored.codexSidebarFastMode).toBe(true);

    cleanup();
    await ready();
    expect((await screen.findByRole("button", { name: "Fast mode" })).getAttribute("aria-pressed")).toBe("true");
    fireEvent.change(screen.getByRole("textbox", { name: "Message Browser Control" }), { target: { value: "List my tabs" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
    expect(requests.findLast((request) => request.type === "CHAT_SEND")).toMatchObject({ fastMode: true });
    await act(async () => emit("chat.turnCompleted", { turn: { id: "turn-teach", status: "completed" } }));

    fireEvent.click(screen.getByRole("button", { name: /Model,/ }));
    fireEvent.click(screen.getByRole("option", { name: "Beta" }));
    expect(screen.queryByRole("button", { name: "Fast mode" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Message Browser Control" }), { target: { value: "Check my tabs again" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
    expect(requests.findLast((request) => request.type === "CHAT_SEND")).toMatchObject({ model: "beta", fastMode: undefined });
  });

  it("updates one activity row through running/failure and clears the running border and notice after completion", async () => {
    await ready();
    vi.useFakeTimers();
    const call = { callId: "call-1", namespace: "tabs", tool: "list", turnId: "turn-1", threadId: "thread-1" };
    act(() => {
      emit("chat.delta", { turnId: "turn-1", delta: "Checking tabs" });
      emit("tool.status", { ...call, status: "requested" });
    });
    const composer = screen.getByRole("form", { name: "Message composer" });
    expect(composer.classList.contains("composer-running")).toBe(true);
    const row = screen.getByText("Browser · tabs.list").closest("li");
    act(() => emit("tool.status", { ...call, status: "running" }));
    expect(screen.getByText("Browser · tabs.list").closest("li")).toBe(row);
    expect(within(row!).getByText("running")).toBeTruthy();
    act(() => emit("tool.status", { ...call, status: "failed", error: "Test failure" }));
    expect(screen.getAllByText("Browser · tabs.list")).toHaveLength(1);
    expect(within(row!).getByText("Test failure")).toBeTruthy();
    act(() => emit("tool.status", { ...call, callId: "call-2", status: "succeeded" }));
    act(() => emit("chat.turnCompleted", { turn: { id: "turn-1", status: "completed" } }));
    expect(composer.classList.contains("composer-running")).toBe(false);
    expect(screen.getByText(/Task complete —/)).toBeTruthy();
    act(() => vi.advanceTimersByTime(9_999));
    expect(screen.getByText(/Task complete —/)).toBeTruthy();
    await act(async () => vi.advanceTimersByTime(1));
    expect(screen.queryByText(/Task complete —/)).toBeNull();
    expect(requests.some((request) => request.type === "COMPLETION_NOTICE_DISMISS")).toBe(true);
  });

  it("does not resurrect an old completion notice when reopening the sidebar", async () => {
    restoredNotice = { message: "Old task complete", timestamp: Date.now() - 11_000 };
    await ready();
    expect(screen.queryByText("Old task complete")).toBeNull();
  });

  it("clears the running highlight when Codex reports an error", async () => {
    await ready();
    act(() => emit("chat.delta", { turnId: "failed-turn", delta: "Starting" }));
    const composer = screen.getByRole("form", { name: "Message composer" });
    expect(composer.classList.contains("composer-running")).toBe(true);
    act(() => emit("chat.error", { message: "Test failure" }));
    expect(composer.classList.contains("composer-running")).toBe(false);
  });

  it("clears the running highlight when Stop finishes interrupting a turn", async () => {
    stored.codexSidebarState = { threadId: "thread-1", currentConversationId: "test-chat", messages: [], theme: "system", selectedModel: "" };
    await ready();
    act(() => emit("chat.delta", { turnId: "stopped-turn", delta: "Starting" }));
    const composer = screen.getByRole("form", { name: "Message composer" });
    expect(composer.classList.contains("composer-running")).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop response" })); });
    expect(composer.classList.contains("composer-running")).toBe(false);
    expect(requests.some((request) => request.type === "CHAT_INTERRUPT" && request.turnId === "stopped-turn")).toBe(true);
  });

  it("interrupts an accepted mid-task turn once and ignores its late events", async () => {
    await ready();
    fireEvent.change(screen.getByRole("textbox", { name: "Message Browser Control" }), { target: { value: "Fill five test customers" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
    act(() => {
      emit("chat.delta", { turnId: "turn-teach", delta: "Working on customer two" });
      emit("tool.status", { threadId: "thread-teach", turnId: "turn-teach", callId: "fill-2", namespace: "page", tool: "fill", status: "running" });
    });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop response" })));
    const interrupts = requests.filter(request => request.type === "CHAT_INTERRUPT" || request.type === "CHAT_CANCEL_SEND");
    expect(interrupts).toEqual([expect.objectContaining({ type: "CHAT_INTERRUPT", turnId: "turn-teach" })]);
    expect(screen.getByText(/Stopped/)).toBeTruthy();
    act(() => {
      emit("chat.turnCompleted", { turn: { id: "turn-teach", status: "interrupted" } });
      emit("chat.delta", { turnId: "turn-teach", delta: "Should be ignored" });
      emit("tool.permission", { callId: "late-permission", origin: "https://example.com", originPattern: "https://example.com/*" });
    });
    expect(screen.queryByText(/Should be ignored/)).toBeNull();
    expect(screen.queryByText("Allow browser actions here?")).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop response" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Message Browser Control" }), { target: { value: "A new request" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
    act(() => emit("chat.delta", { turnId: "new-turn", delta: "New response" }));
    act(() => {
      emit("chat.turnCompleted", { turn: { id: "turn-teach", status: "interrupted" } });
      emit("chat.error", { turnId: "turn-teach", message: "Late stopped-turn error" });
    });
    expect(screen.getByRole("button", { name: "Stop response" })).toBeTruthy();
  });

  it("cancels a pending send once and ignores a late acceptance", async () => {
    let accept!: (value: unknown) => void;
    sendChat = () => new Promise(resolve => { accept = resolve; });
    await ready();
    fireEvent.change(screen.getByRole("textbox", { name: "Message Browser Control" }), { target: { value: "Start pending test" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
    await vi.waitFor(() => expect(requests.some(request => request.type === "CHAT_SEND")).toBe(true));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop response" })));
    expect(requests.filter(request => request.type === "CHAT_CANCEL_SEND")).toHaveLength(1);
    await act(async () => accept({ turnId: "late-turn" }));
    expect(requests.filter(request => request.type === "CHAT_INTERRUPT")).toHaveLength(0);
    act(() => emit("chat.delta", { turnId: "late-turn", delta: "Unwanted late output" }));
    expect(screen.queryByText(/Unwanted late output/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop response" })).toBeNull();
  });

  it("shows a real interrupt failure without claiming the task stopped successfully", async () => {
    interruptChat = async () => { throw new Error("Companion disconnected"); };
    stored.codexSidebarState = { threadId: "thread-1", currentConversationId: "test-chat", messages: [], theme: "system", selectedModel: "" };
    await ready();
    act(() => emit("chat.delta", { turnId: "turn-failure", delta: "Working" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop response" })));
    expect(screen.getByText(/Companion disconnected/)).toBeTruthy();
    expect(screen.queryByText(/Stopped\./)).toBeNull();
  });

  it("uses the remaining notice lifetime after reopening instead of starting another ten seconds", async () => {
    vi.useFakeTimers();
    restoredNotice = { message: "Recent task complete", timestamp: Date.now() - 9_000 };
    await act(async () => { render(<App />); });
    expect(screen.getByText("Recent task complete")).toBeTruthy();
    act(() => vi.advanceTimersByTime(999));
    expect(screen.getByText("Recent task complete")).toBeTruthy();
    await act(async () => vi.advanceTimersByTime(1));
    expect(screen.queryByText("Recent task complete")).toBeNull();
  });
});


it("keeps incognito chat out of saved conversation payloads and history while preserving regular chats", async () => {
  stored.codexSidebarState = { threadId: "regular-thread", currentConversationId: "regular-chat", messages: [{ id: "regular-user", role: "user", text: "Saved regular conversation" }], theme: "system", selectedModel: "" };
  await ready();
  fireEvent.click(screen.getByRole("button", { name: "Start incognito chat" }));
  expect(screen.getByRole("button", { name: "Start incognito chat" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.change(screen.getByRole("textbox", { name: "Message Browser Control" }), { target: { value: "Temporary private question" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send message" })));
  expect(requests.find(request => request.type === "CHAT_START")).toMatchObject({ incognito: true, memoryEnabled: false, memoryVersion: 2 });
  act(() => { emit("chat.delta", { turnId: "turn-teach", delta: "Temporary private answer" }); emit("chat.turnCompleted", { turn: { id: "turn-teach", status: "completed" } }); });
  expect(screen.getByText("Temporary private answer")).toBeTruthy();
  expect((screen.getByRole("button", { name: /Fork/ }) as HTMLButtonElement).disabled).toBe(true);
  await vi.waitFor(() => {
    const saves = requests.filter(request => request.type === "CONVERSATION_SAVE");
    expect(saves.length).toBeGreaterThan(0);
    expect(JSON.stringify(saves)).not.toContain("Temporary private");
    expect(saves.at(-1)?.snapshot).toMatchObject({ threadId: null, messages: [], conversationHistory: [expect.objectContaining({ title: "Saved regular conversation" })] });
  });
  fireEvent.click(screen.getByRole("button", { name: "Open conversation history" }));
  expect(within(screen.getByRole("region", { name: "Conversation history" })).getByText("Saved regular conversation")).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Conversation history" })).queryByText("Temporary private question")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Start a new chat" }));
  await vi.waitFor(() => expect(requests.some(request => request.type === "CHAT_DISCARD" && request.threadId === "thread-teach")).toBe(true));
  expect(screen.getByRole("button", { name: "Start incognito chat" }).getAttribute("aria-pressed")).toBe("false");
});
