import { executePageTool, locateReplayTarget, replayDocumentToken, setPageTaskIndicator } from "./page-executor-host";
import { decidePageAction, type PageTargetDescription } from "./page-policy";
import type { ElementRef, PageToolCall } from "../shared/page-tools";
import type { ReplayPageGuard, ReplayResult, ReplayStep, SkillReplay } from "../shared/skill-replay";
import { isConsequentialRecordingText, isPurchaseRecordingText, publicLocation } from "../shared/skill-text";

const TARGET_WAIT_MS = 1_500;

class MissingReplayTarget extends Error {}

function actionArguments(step: ReplayStep, ref: ElementRef, value: string | undefined) {
  switch (step.kind) {
    case "click": return { ref };
    case "fill": return { ref, value, mode: "replace" };
    case "select": return { ref, value: step.option };
    case "check": return { ref, checked: step.checked };
  }
}

async function locate(tabId: number, guard: ReplayPageGuard, signal: AbortSignal) {
  const deadline = performance.now() + TARGET_WAIT_MS;
  do {
    signal.throwIfAborted();
    const match = await locateReplayTarget(tabId, guard);
    if (match) return match;
    await new Promise((resolve) => setTimeout(resolve, 75));
  } while (performance.now() < deadline);
  throw new MissingReplayTarget(`The recorded control “${guard.label}” is missing or covered.`);
}

function assertReplayPolicy(call: PageToolCall, target: PageTargetDescription): void {
  // Anything that requires an approval or auto-review stays in chat.
  const policy = decidePageAction(call, target, "ask");
  if (policy.decision === "refuse") throw new Error(policy.reason);
  if (target.disabled || target.sensitive || target.href || target.newTab || target.download || target.submitter
    || isPurchaseRecordingText(target.label) || isConsequentialRecordingText(target.label)
    || policy.decision === "confirm") {
    throw new Error("The recorded control now needs review. Use the skill in chat to continue.");
  }
}

export async function executeSkillReplay(options: {
  runId: string;
  tabId: number;
  url: string;
  replay: SkillReplay;
  values: string[];
  actionLimit: number;
  signal: AbortSignal;
  verifyAccess: (tabId: number, url: string) => Promise<void>;
  progress: (completed: number, total: number) => void;
  documentToken?: string;
  beforeFinalClick?: () => Promise<void>;
  consumeAction?: () => void;
}): Promise<ReplayResult> {
  const { runId, tabId, url, replay, values, actionLimit, signal, verifyAccess, progress } = options;
  const location = publicLocation(url);
  const total = replay.steps.length;
  if (location?.origin !== replay.origin || location.path !== replay.path) throw new Error(`Open the recorded page (${replay.origin}${replay.path}) in the active tab and try again.`);
  if (total > actionLimit) throw new Error(`This replay exceeds the ${actionLimit}-action limit.`);
  if (values.length !== replay.steps.filter((step) => step.kind === "fill").length) throw new Error("Enter a value for each recorded text field.");
  let completed = 0;
  let dispatched = 0;
  let valueIndex = 0;
  const checkAccess = async () => {
    signal.throwIfAborted();
    await verifyAccess(tabId, url);
    signal.throwIfAborted();
  };
  const dispatch = async (call: PageToolCall, guard: ReplayPageGuard, expectedTarget?: string) => {
    await checkAccess();
    if (dispatched >= actionLimit) throw new Error(`This replay reached the ${actionLimit}-action limit.`);
    options.consumeAction?.();
    dispatched++;
    return executePageTool(call, tabId, expectedTarget, { target: guard, signal });
  };
  await checkAccess();
  const documentToken = await replayDocumentToken(tabId, url);
  if (options.documentToken && options.documentToken !== documentToken) throw new Error("The linked page changed or reloaded.");
  signal.throwIfAborted();
  await setPageTaskIndicator(tabId, true);
  try {
    for (const [index, step] of replay.steps.entries()) {
      await checkAccess();
      const guard = { url, documentToken, role: step.role, label: step.label };
      let match = await locate(tabId, guard, signal);
      const idempotencyKey = `${runId}:${index + 1}`;
      const value = step.kind === "fill" ? values[valueIndex++] : undefined;
      const buildCall = (ref: ElementRef): PageToolCall => ({
        requestId: idempotencyKey, callId: idempotencyKey, turnId: runId, threadId: runId,
        namespace: "page", tool: step.kind,
        arguments: { ...actionArguments(step, ref, value), idempotencyKey },
      });
      if (!match.inViewport) {
        assertReplayPolicy(buildCall(match.ref), match.target);
        const scrollKey = `${idempotencyKey}:scroll`;
        await dispatch({
          requestId: scrollKey, callId: scrollKey, turnId: runId, threadId: runId,
          namespace: "page", tool: "scroll",
          arguments: { ref: match.ref, direction: "element", idempotencyKey: scrollKey },
        }, guard);
        match = await locate(tabId, guard, signal);
      }
      const call = buildCall(match.ref);
      assertReplayPolicy(call, match.target);
      if (options.beforeFinalClick && index === total - 1) {
        if (step.kind !== "click" || match.target.tag !== "button" || match.target.formAssociated) {
          throw new Error("A callable skill requires a regular button outside a form.");
        }
        await options.beforeFinalClick();
      }
      const result = await dispatch(call, guard, JSON.stringify(match.target));
      completed++;
      progress(completed, total);
      if (step.kind === "click" && result && typeof result === "object" && "popupAttempts" in result
        && (result.popupAttempts !== 0 || ("popupCollectionFailed" in result && result.popupCollectionFailed))) {
        throw new Error("The page attempted to open another tab. Review the page before continuing.");
      }
      await checkAccess();
    }
    return { status: "completed", completed, total };
  } catch (error) {
    return {
      status: signal.aborted ? "stopped" : "blocked",
      completed,
      total,
      ...(error instanceof MissingReplayTarget ? { missingStep: completed } : {}),
      reason: signal.aborted ? "Stopped by you." : error instanceof Error ? error.message : "The page action failed.",
    };
  } finally {
    await setPageTaskIndicator(tabId, false);
  }
}
