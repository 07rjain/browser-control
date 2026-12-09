import { z } from "zod";
import { conversationSnapshotSchema } from "./conversation-state";
import { attachmentOperationSchema, pageAttachmentSummarySchema } from "./attachments";
import { memoryWriteSchema } from "./memory";
import { chatSettingsSchema } from "./chat-settings";
import { replayValuesSchema } from "./skill-replay";

export const pageAttachmentSchema = pageAttachmentSummarySchema.extend({
  url: z.string().url(),
  selectedText: z.string().max(8_000),
  readableText: z.string().max(24_000),
  characterCount: z.number().int().nonnegative(),
  truncated: z.boolean(),
});

export type PageAttachment = z.infer<typeof pageAttachmentSchema>;

export const accountSchema = z
  .object({
    type: z.literal("chatgpt"),
    email: z.string().email().nullable(),
    planType: z.string().nullable(),
  })
  .nullable();

const requestBase = z.object({ requestId: z.string().uuid() });

export const uiRequestSchema = z.discriminatedUnion("type", [
  requestBase.extend({ type: z.literal("EXTENSION_UPDATE_READ") }),
  requestBase.extend({ type: z.literal("EXTENSION_UPDATE_CHECK") }),
  requestBase.extend({ type: z.literal("BRIDGE_STATUS") }),
  requestBase.extend({ type: z.literal("BROWSER_STATE_READ") }),
  requestBase.extend({ type: z.literal("COMPLETION_NOTICE_DISMISS") }),
  requestBase.extend({ type: z.literal("ACCOUNT_READ") }),
  requestBase.extend({ type: z.literal("AUTH_LOGIN") }),
  requestBase.extend({ type: z.literal("AUTH_CANCEL"), loginId: z.string().min(1) }),
  requestBase.extend({ type: z.literal("AUTH_LOGOUT") }),
  requestBase.extend({ type: z.literal("DELETE_ALL_LOCAL_DATA") }),
  requestBase.extend({ type: z.literal("MODELS_READ") }),
  requestBase.extend({ type: z.literal("AUTO_REVIEW_READ"), retry: z.boolean().optional() }),
  requestBase.extend({ type: z.literal("MEMORY_READ") }),
  requestBase.extend({ type: z.literal("MEMORY_WRITE"), change: memoryWriteSchema }),
  requestBase.extend({ type: z.literal("CHAT_SETTINGS_READ") }),
  requestBase.extend({ type: z.literal("CHAT_SETTINGS_WRITE"), settings: chatSettingsSchema }),
  requestBase.extend({ type: z.literal("ATTACHMENTS_REQUEST"), request: attachmentOperationSchema }),
  requestBase.extend({ type: z.literal("CHAT_START"), incognito: z.boolean().optional(), memoryVersion: z.literal(2).optional(), memoryEnabled: z.boolean().optional(), model: z.string().min(1).max(120).optional() }),
  requestBase.extend({ type: z.literal("CHAT_DISCARD"), threadId: z.string().min(1) }),
  requestBase.extend({ type: z.literal("CHAT_RESUME"), memoryVersion: z.literal(2).optional(), threadId: z.string().min(1), model: z.string().min(1).max(120).optional() }),
  requestBase.extend({
    type: z.literal("CHAT_FORK"),
    memoryVersion: z.literal(2).optional(),
    threadId: z.string().min(1),
    lastTurnId: z.string().min(1),
  }),
  requestBase.extend({
    type: z.literal("CHAT_SEND"),
    memoryVersion: z.literal(2).optional(),
    threadId: z.string().min(1),
    text: z.string().max(80_000),
    pageContext: pageAttachmentSchema.optional(),
    attachments: z.array(z.string().uuid()).max(5).optional(),
    owner: z.string().uuid().optional(),
    clientMessageId: z.string().uuid(),
    model: z.string().min(1).max(120).optional(),
    fastMode: z.boolean().optional(),
  }).refine((request) => request.text.trim().length > 0 || Boolean(request.attachments?.length) || Boolean(request.pageContext), "Enter a message or attach a file."),
  requestBase.extend({ type: z.literal("CHAT_CANCEL_SEND"), threadId: z.string().min(1), clientMessageId: z.string().uuid() }),
  requestBase.extend({
    type: z.literal("CHAT_INTERRUPT"),
    threadId: z.string().min(1),
    turnId: z.string().min(1),
  }),
  requestBase.extend({ type: z.literal("PAGE_ATTACH") }),
  requestBase.extend({
    type: z.literal("PAGE_CONTROL_PERMISSION_RESULT"),
    callId: z.string().min(1),
    originPattern: z.string().min(1),
    granted: z.boolean(),
  }),
  requestBase.extend({
    type: z.literal("BROWSER_TASK_CANCEL"),
    threadId: z.string().min(1),
    turnId: z.string().min(1).optional(),
  }),
  requestBase.extend({
    type: z.literal("WORKING_TAB_FOCUS"),
    threadId: z.string().min(1),
  }),
  requestBase.extend({
    type: z.literal("OPEN_EXTERNAL"),
    url: z.string().url(),
  }),
  requestBase.extend({
    type: z.literal("TOOL_DECISION"),
    callId: z.string().min(1),
    approved: z.boolean(),
  }),
  requestBase.extend({ type: z.literal("SKILLS_LIST") }),
  requestBase.extend({
    type: z.literal("SKILLS_SET_ENABLED"),
    name: z.string().min(1).max(100),
    enabled: z.boolean(),
  }),
  requestBase.extend({
    type: z.literal("SKILLS_DELETE"),
    name: z.string().min(1).max(100),
  }),
  requestBase.extend({ type: z.literal("RECORDING_READ") }),
  requestBase.extend({
    type: z.literal("RECORDING_START"),
    description: z.string().trim().min(1).max(500),
  }),
  requestBase.extend({ type: z.literal("RECORDING_STOP") }),
  requestBase.extend({ type: z.literal("RECORDING_CANCEL") }),
  requestBase.extend({
    type: z.literal("RECORDING_GRANT"),
    originPattern: z.string().min(1).max(300),
    granted: z.boolean(),
  }),
  requestBase.extend({
    type: z.literal("RECORDING_UPDATE"),
    name: z.string().max(100).optional(),
    description: z.string().max(500).optional(),
    notes: z.string().max(4_000).optional(),
    deleteStepId: z.string().uuid().optional(),
    keepExample: z.object({ stepId: z.string().uuid(), keep: z.boolean() }).optional(),
  }),
  requestBase.extend({ type: z.literal("RECORDING_SAVE") }),
  requestBase.extend({ type: z.literal("SKILL_REPLAY_RUN"), runId: z.uuid(), name: z.string().min(1).max(100), values: replayValuesSchema }),
  requestBase.extend({ type: z.literal("SKILL_REPLAY_STOP"), runId: z.uuid() }),
  requestBase.extend({
    type: z.literal("CONVERSATION_SAVE"),
    snapshot: conversationSnapshotSchema,
  }),
  requestBase.extend({ type: z.literal("CONVERSATION_CLEAR") }),
]);

export const sidebarSkillSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().min(1).max(500),
  enabled: z.boolean(),
  replayInputs: z.array(z.string().min(1).max(79)).max(100).optional(),
  mcpEligible: z.boolean().optional(),
});

export type SidebarSkill = z.infer<typeof sidebarSkillSchema>;

export const skillsListResponseSchema = z.object({
  skills: z.array(sidebarSkillSchema),
});

export const skillEnabledResponseSchema = z.object({
  name: z.string().min(1).max(100),
  enabled: z.boolean(),
});

export const skillDeletedResponseSchema = z.object({
  name: z.string().min(1).max(100),
  deleted: z.literal(true),
});

export const skillSavedResponseSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().min(1).max(500),
});

export type UiRequest = z.infer<typeof uiRequestSchema>;

export type UiResponse =
  | { ok: true; data?: unknown }
  | { ok: false; error: string; code?: string; details?: unknown };

export const nativeEnvelopeSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("response"),
    id: z.string().min(1),
    ok: z.boolean(),
    data: z.unknown().optional(),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal("event"),
    event: z.string().min(1),
    data: z.unknown().optional(),
  }),
]);

export type NativeEnvelope = z.infer<typeof nativeEnvelopeSchema>;

export interface SidebarEvent {
  source: "codex-sidebar-background";
  event: string;
  data?: unknown;
}

export function isSafeHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function sanitizeMarkdownUrl(value: string): string {
  return isSafeHttpUrl(value) ? new URL(value).href : "";
}
