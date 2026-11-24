// Chrome injects this file as a classic script, so it cannot import other chunks.
const RECORDER_PORT_NAME = "codex-page-recorder";
const SENSITIVE_RECORDING_PATTERN =
  /(password|passcode|one[-_\s]?time|otp|verification[-_\s]?code|credit[-_\s]?card|card[-_\s]?number|\bcc-|cvv|cvc|security[-_\s]?code|private[-_\s]?key|secret|recovery|social[-_\s]?security|\bssn\b|aadhaar|pan[-_\s]?number|api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|auth[-_]?token|bearer|authorization|cc-exp|card[-_\s]?expir)/i;
const PURCHASE_RECORDING_PATTERN =
  /\b(buy|checkout|pay|purchase|place order|confirm order|transfer|send money|bet|wager)\b/i;

function cleanPageLabel(value: string, max = 80): string {
  return value
    // eslint-disable-next-line no-control-regex -- Remove control characters from page-supplied labels.
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/[`#"\\]/g, "")
    .replace(/-{3,}/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function cleanRole(value: string): string {
  const role = value.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 40);
  return role || "control";
}

interface RecorderGlobal {
  __codexPageRecorder?: { restart: () => void };
}

interface RecordingEvent {
  isTrusted: boolean;
  type: string;
  composedPath: () => EventTarget[];
  key?: string;
  deltaY?: number;
}

type AllowedKey = "Enter" | "Escape" | "Tab" | "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

type RecorderReport =
  | { kind: "click"; role: string; label: string }
  | { kind: "fill"; role: string; label: string; example: string }
  | { kind: "select"; role: string; label: string; option: string }
  | { kind: "check"; role: string; label: string; checked: boolean }
  | { kind: "keypress"; key: AllowedKey }
  | { kind: "scroll"; direction: "up" | "down" | "top" | "bottom" }
  | { kind: "submit"; label: string }
  | { kind: "drag"; sourceLabel: string; targetLabel: string }
  | { kind: "skipped"; reason: "sensitive" | "purchase" };

const INTERACTIVE_SELECTOR = [
  "a[href]",
  "button",
  "input:not([type='hidden'])",
  "textarea",
  "select",
  "[contenteditable]:not([contenteditable='false'])",
  "[role='button']",
  "[role='link']",
  "[role='menuitem']",
  "[role='tab']",
  "[role='checkbox']",
  "[role='radio']",
  "[role='combobox']",
  "[role='textbox']",
].join(",");

const ALLOWED_KEYS = new Set(["Enter", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

const recorderGlobal = globalThis as typeof globalThis & RecorderGlobal;

if (recorderGlobal.__codexPageRecorder) {
  recorderGlobal.__codexPageRecorder.restart();
} else {
  let port: chrome.runtime.Port | null = null;
  let nonce = "";
  let listening = false;
  let stopped = false;
  let retries = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let frameHost: HTMLDivElement | null = null;
  let scrollTimer: ReturnType<typeof setTimeout> | null = null;
  let scrollDirection: "up" | "down" | null = null;
  let dragSource: Element | null = null;
  const passwordFields = new WeakSet<Element>();
  let reportedSkips = new WeakSet<Element>();
  let lastRecordedValues = new WeakMap<Element, string>();
  const fillTimers = new Map<Element, ReturnType<typeof setTimeout>>();

  function clearFrame(): void {
    frameHost?.remove();
    frameHost = null;
  }

  function showFrame(): void {
    if (frameHost?.isConnected) return;
    const host = document.createElement("div");
    host.setAttribute("aria-hidden", "true");
    host.dataset.browserControlRecording = "active";
    host.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;display:block!important;pointer-events:none!important;z-index:2147483646!important;";
    const shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      .frame { position: fixed; inset: 0; box-sizing: border-box; border: 3px solid rgba(226, 163, 58, .92); box-shadow: inset 0 0 22px rgba(226, 163, 58, .16); }
      .badge { position: fixed; top: 10px; left: 50%; transform: translateX(-50%); max-width: calc(100vw - 32px); padding: 7px 11px; border: 1px solid rgba(255, 255, 255, .18); border-radius: 999px; background: rgba(20, 22, 27, .92); color: #fff; font: 600 12px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; white-space: nowrap; }
    `;
    const frame = document.createElement("div");
    frame.className = "frame";
    const badge = document.createElement("div");
    badge.className = "badge";
    badge.textContent = "Recording a skill";
    shadow.append(style, frame, badge);
    document.documentElement.append(host);
    frameHost = host;
  }

  function isCrossFrame(element: Node, name: string): boolean {
    const view = element.ownerDocument?.defaultView as (Window & Record<string, unknown>) | null;
    const constructor = view?.[name];
    return typeof constructor === "function" && element instanceof (constructor as new () => Node);
  }

  function isContentEditable(element: Element): boolean {
    if (!isCrossFrame(element, "HTMLElement")) return false;
    const attribute = element.getAttribute("contenteditable");
    return (element as HTMLElement).isContentEditable || attribute === "" || attribute === "true" || attribute === "plaintext-only";
  }

  function rawLabel(element: Element): string {
    const aria = element.getAttribute("aria-label") ?? "";
    if (aria.trim()) return aria;
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      const label = labelledBy
        .split(/\s+/)
        .map((id) => element.ownerDocument.getElementById(id)?.textContent ?? "")
        .join(" ");
      if (label.trim()) return label;
    }
    if (isCrossFrame(element, "HTMLInputElement") || isCrossFrame(element, "HTMLTextAreaElement") || isCrossFrame(element, "HTMLSelectElement")) {
      const field = element as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
      const associated = field.labels
        ? Array.from(field.labels).map((label) => label.textContent ?? "").join(" ")
        : "";
      if (associated.trim()) return associated;
      const placeholder = field.getAttribute("placeholder");
      if (!isCrossFrame(element, "HTMLSelectElement") && placeholder) return placeholder;
    }
    return element.textContent || element.getAttribute("title") || element.getAttribute("alt") || element.getAttribute("name") || "";
  }

  function fieldHaystack(element: Element): string {
    return [
      isCrossFrame(element, "HTMLInputElement") ? (element as HTMLInputElement).type : "",
      element.getAttribute("autocomplete") ?? "",
      element.getAttribute("name") ?? "",
      element.id,
      element.getAttribute("aria-label") ?? "",
      element.getAttribute("placeholder") ?? "",
      rawLabel(element),
    ].join(" ");
  }

  function rememberPassword(element: Element): void {
    if (isCrossFrame(element, "HTMLInputElement") && (element as HTMLInputElement).type === "password") passwordFields.add(element);
  }

  function isSensitiveElement(element: Element): boolean {
    rememberPassword(element);
    if (passwordFields.has(element)) return true;
    if (isCrossFrame(element, "HTMLInputElement") && (element as HTMLInputElement).type === "file") return true;
    const field = isCrossFrame(element, "HTMLInputElement") || isCrossFrame(element, "HTMLTextAreaElement") || isCrossFrame(element, "HTMLSelectElement") || isContentEditable(element);
    if (!field) return false;
    return SENSITIVE_RECORDING_PATTERN.test(fieldHaystack(element));
  }

  function isElementNode(node: EventTarget): node is Element {
    if (typeof node !== "object" || node === null || !("nodeType" in node) || (node as Node).nodeType !== 1) return false;
    const element = node as Element;
    const view = element.ownerDocument?.defaultView as (Window & { Element?: unknown }) | null;
    return typeof view?.Element === "function" && element instanceof (view.Element as new () => Element);
  }

  function nearestControl(event: RecordingEvent): Element | null {
    for (const node of event.composedPath()) {
      if (!isElementNode(node)) continue;
      if (node.matches(INTERACTIVE_SELECTOR)) return node;
    }
    return null;
  }

  function report(step: RecorderReport): void {
    if (!listening || !nonce || !port) return;
    try {
      port.postMessage({ type: "STEP", nonce, step });
    } catch {
      listening = false;
    }
  }

  function skip(element: Element, reason: "sensitive" | "purchase"): void {
    if (reportedSkips.has(element)) return;
    reportedSkips.add(element);
    report({ kind: "skipped", reason });
  }

  function roleAndLabel(element: Element): { role: string; label: string } {
    const explicit = element.getAttribute("role");
    let role = explicit ?? "";
    if (!role) {
      if (isCrossFrame(element, "HTMLAnchorElement")) role = "link";
      else if (isCrossFrame(element, "HTMLButtonElement")) role = "button";
      else if (isCrossFrame(element, "HTMLTextAreaElement") || isContentEditable(element)) role = "textbox";
      else if (isCrossFrame(element, "HTMLSelectElement")) role = "combobox";
      else if (isCrossFrame(element, "HTMLInputElement")) {
        const type = (element as HTMLInputElement).type;
        if (type === "checkbox") role = "checkbox";
        else if (type === "radio") role = "radio";
        else if (["button", "submit", "reset"].includes(type)) role = "button";
        else role = "textbox";
      } else role = element.tagName.toLowerCase();
    }
    const cleanedRole = cleanRole(role);
    return { role: cleanedRole, label: cleanPageLabel(rawLabel(element)) || cleanedRole };
  }

  function fillTarget(element: Element): Element {
    let current: Element | null = element;
    while (current) {
      if (current.getAttribute("role") === "combobox") return current;
      const root = current.getRootNode();
      current = current.parentElement ?? (isCrossFrame(root, "ShadowRoot") ? (root as ShadowRoot).host : null);
    }
    return element;
  }

  function collectedFieldText(element: Element): string {
    const chunks: string[] = [];
    const visit = (node: Element): void => {
      if (node !== element && node.getAttribute("role") === "listbox") return;
      const tagged = node.getAttribute("email") ?? node.getAttribute("data-email") ?? "";
      if (tagged.trim()) chunks.push(tagged);
      if (isCrossFrame(node, "HTMLInputElement") || isCrossFrame(node, "HTMLTextAreaElement") || isCrossFrame(node, "HTMLSelectElement")) {
        chunks.push((node as HTMLInputElement).value);
      } else if (node === element && isContentEditable(node)) {
        chunks.push(node.textContent ?? "");
      }
      for (const child of Array.from(node.children)) visit(child);
    };
    visit(element);
    return chunks.join(" ");
  }

  function fieldValue(element: Element): string {
    const root = fillTarget(element);
    const collected = collectedFieldText(root);
    const emails = [...new Set(collected.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [])];
    if (emails.length > 0) return cleanPageLabel(emails.join(", "), 200);
    return cleanPageLabel(collected, 200);
  }

  function recordFill(element: Element): void {
    const target = fillTarget(element);
    if (!listening) return;
    if (isSensitiveElement(element) || isSensitiveElement(target)) {
      skip(target, "sensitive");
      return;
    }
    const example = fieldValue(target);
    lastRecordedValues.set(target, example);
    report({ kind: "fill", ...roleAndLabel(target), example });
  }

  function scheduleFill(element: Element): void {
    const existing = fillTimers.get(element);
    if (existing) clearTimeout(existing);
    fillTimers.set(element, setTimeout(() => {
      fillTimers.delete(element);
      recordFill(element);
    }, 400));
  }

  function flushPending(): void {
    for (const [element, timer] of fillTimers) {
      clearTimeout(timer);
      recordFill(element);
    }
    fillTimers.clear();
    if (scrollTimer) clearTimeout(scrollTimer);
    flushScroll();
  }

  function clearPending(): void {
    for (const timer of fillTimers.values()) clearTimeout(timer);
    fillTimers.clear();
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = null;
    scrollDirection = null;
    dragSource = null;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  function connect(): void {
    if (stopped || port) return;
    const connection = chrome.runtime.connect({ name: RECORDER_PORT_NAME });
    port = connection;
    connection.onMessage.addListener((message: unknown) => {
      if (port !== connection || !message || typeof message !== "object") return;
      const command = message as { type?: string; nonce?: string; requestId?: string };
      if (command.type === "STOP") {
        stopped = true;
        listening = false;
        nonce = "";
        clearPending();
        clearFrame();
        port = null;
        connection.disconnect();
        return;
      }
      if (command.type === "FLUSH" && command.nonce === nonce && typeof command.requestId === "string") {
        flushPending();
        listening = false;
        connection.postMessage({ type: "FLUSHED", nonce, requestId: command.requestId });
        return;
      }
      if (command.type === "START" && typeof command.nonce === "string" && command.nonce.length > 0) {
        if (nonce !== command.nonce) {
          clearPending();
          reportedSkips = new WeakSet<Element>();
          lastRecordedValues = new WeakMap<Element, string>();
        }
        nonce = command.nonce;
        listening = true;
        retries = 0;
        showFrame();
      }
    });
    connection.onDisconnect.addListener(() => {
      if (port !== connection) return;
      port = null;
      listening = false;
      clearPending();
      clearFrame();
      if (stopped || retries >= 3) return;
      retries += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, 250);
    });
  }

  function restart(): void {
    if (port) return;
    clearPending();
    stopped = false;
    retries = 0;
    connect();
  }

  function onClick(event: RecordingEvent): void {
    if (!listening || !event.isTrusted || event.type !== "click") return;
    flushPending();
    const target = nearestControl(event);
    if (!target) return;
    if (isSensitiveElement(target)) {
      skip(target, "sensitive");
      return;
    }
    const identity = roleAndLabel(target);
    const href = isCrossFrame(target, "HTMLAnchorElement") ? (target as HTMLAnchorElement).href : "";
    if (PURCHASE_RECORDING_PATTERN.test(`${identity.label} ${href}`)) {
      skip(target, "purchase");
      return;
    }
    report({ kind: "click", ...identity });
  }

  function onInput(event: RecordingEvent): void {
    if (!listening || !event.isTrusted || (event.type !== "input" && event.type !== "change")) return;
    const target = nearestControl(event);
    if (!target) return;
    rememberPassword(target);
    if (isSensitiveElement(target)) {
      skip(target, "sensitive");
      return;
    }
    if (isCrossFrame(target, "HTMLSelectElement")) {
      if (event.type !== "change") return;
      const identity = roleAndLabel(target);
      const field = target as HTMLSelectElement;
      const option = cleanPageLabel(field.selectedOptions[0]?.textContent ?? field.value);
      if (SENSITIVE_RECORDING_PATTERN.test(`${fieldHaystack(target)} ${option}`)) {
        skip(target, "sensitive");
        return;
      }
      if (identity.label && option) report({ kind: "select", ...identity, option });
      return;
    }
    if (isCrossFrame(target, "HTMLInputElement") && ["checkbox", "radio"].includes((target as HTMLInputElement).type)) {
      if (event.type !== "change") return;
      const identity = roleAndLabel(target);
      if (identity.label) report({ kind: "check", ...identity, checked: (target as HTMLInputElement).checked });
      return;
    }
    if (
      isCrossFrame(target, "HTMLInputElement") ||
      isCrossFrame(target, "HTMLTextAreaElement") ||
      isContentEditable(target)
    ) {
      if (event.type === "change" && (fillTimers.has(target) || lastRecordedValues.get(fillTarget(target)) === fieldValue(target))) return;
      scheduleFill(target);
    }
  }

  function allowedKey(value: string | undefined): AllowedKey | null {
    if (value === "Enter" || value === "Escape" || value === "Tab" || value === "ArrowUp" || value === "ArrowDown" || value === "ArrowLeft" || value === "ArrowRight") {
      return value;
    }
    return null;
  }

  function onKeyDown(event: RecordingEvent): void {
    const key = allowedKey(event.key);
    if (!listening || !event.isTrusted || event.type !== "keydown" || !key || !ALLOWED_KEYS.has(key)) return;
    const target = nearestControl(event);
    if (target && isSensitiveElement(target)) {
      skip(target, "sensitive");
      return;
    }
    report({ kind: "keypress", key });
  }

  function onSubmit(event: RecordingEvent): void {
    if (!listening || !event.isTrusted || event.type !== "submit") return;
    const target = event.composedPath().find((node): node is HTMLFormElement => isElementNode(node) && isCrossFrame(node, "HTMLFormElement")) ?? null;
    const label = cleanPageLabel(target ? rawLabel(target) : "") || "form";
    if (PURCHASE_RECORDING_PATTERN.test(label)) {
      if (target) skip(target, "purchase");
      else report({ kind: "skipped", reason: "purchase" });
      return;
    }
    report({ kind: "submit", label });
  }

  function onDrag(event: RecordingEvent): void {
    if (!listening || !event.isTrusted) return;
    const target = nearestControl(event);
    if (!target) return;
    if (event.type === "dragstart") {
      dragSource = isSensitiveElement(target) ? null : target;
      return;
    }
    if (event.type !== "drop" || !dragSource || dragSource === target) return;
    if (isSensitiveElement(target)) {
      skip(target, "sensitive");
      dragSource = null;
      return;
    }
    const sourceLabel = roleAndLabel(dragSource).label;
    const targetLabel = roleAndLabel(target).label;
    dragSource = null;
    if (!sourceLabel || !targetLabel) return;
    report({ kind: "drag", sourceLabel, targetLabel });
  }

  function flushScroll(): void {
    scrollTimer = null;
    if (!listening || !scrollDirection) return;
    const direction = scrollDirection;
    scrollDirection = null;
    report({ kind: "scroll", direction });
  }

  function onWheel(event: RecordingEvent): void {
    if (!listening || !event.isTrusted || event.type !== "wheel" || typeof event.deltaY !== "number") return;
    if (Math.abs(event.deltaY) < 12) return;
    scrollDirection = event.deltaY > 0 ? "down" : "up";
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(flushScroll, 300);
  }

  function asRecordingEvent(event: Event): RecordingEvent {
    // Test-only. The page cannot set this global because the recorder runs in an isolated world.
    const trustedEvents = (globalThis as { __codexRecorderTrustedEvents?: WeakSet<Event> }).__codexRecorderTrustedEvents;
    return {
      isTrusted: event.isTrusted || trustedEvents?.has(event) === true,
      type: event.type,
      composedPath: () => event.composedPath(),
      key: "key" in event && typeof event.key === "string" ? event.key : undefined,
      deltaY: "deltaY" in event && typeof event.deltaY === "number" ? event.deltaY : undefined,
    };
  }

  const watchedDocuments = new WeakSet<Document>();

  function childDocument(frame: HTMLIFrameElement): Document | null {
    try {
      return frame.contentDocument;
    } catch {
      return null;
    }
  }

  function attachFrame(frame: HTMLIFrameElement): void {
    const child = childDocument(frame);
    if (child) watchDocument(child);
  }

  function watchDocument(doc: Document): void {
    if (!doc.documentElement || watchedDocuments.has(doc)) return;
    watchedDocuments.add(doc);
    doc.addEventListener("click", (event) => onClick(asRecordingEvent(event)), true);
    doc.addEventListener("input", (event) => onInput(asRecordingEvent(event)), true);
    doc.addEventListener("change", (event) => onInput(asRecordingEvent(event)), true);
    doc.addEventListener("keydown", (event) => onKeyDown(asRecordingEvent(event)), true);
    doc.addEventListener("submit", (event) => onSubmit(asRecordingEvent(event)), true);
    doc.addEventListener("dragstart", (event) => onDrag(asRecordingEvent(event)), true);
    doc.addEventListener("drop", (event) => onDrag(asRecordingEvent(event)), true);
    doc.addEventListener("wheel", (event) => onWheel(asRecordingEvent(event)), true);
    doc.addEventListener("focusin", (event) => {
      if (event.target && isElementNode(event.target)) rememberPassword(event.target);
    }, true);
    doc.addEventListener("load", (event) => {
      if (event.target && isElementNode(event.target) && isCrossFrame(event.target, "HTMLIFrameElement")) attachFrame(event.target as HTMLIFrameElement);
    }, true);
    const attachNode = (node: Node): void => {
      if (!isElementNode(node)) return;
      if (isCrossFrame(node, "HTMLIFrameElement")) attachFrame(node as HTMLIFrameElement);
      for (const frame of Array.from(node.querySelectorAll("iframe"))) {
        attachFrame(frame);
      }
    };
    attachNode(doc.documentElement);
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) attachNode(node);
      }
    });
    observer.observe(doc.documentElement, { childList: true, subtree: true });
  }

  watchDocument(document);
  recorderGlobal.__codexPageRecorder = { restart };
  restart();
}

export {};
