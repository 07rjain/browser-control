import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { discoverSkillsOnDisk, readNamedSkillReplay, readNamedSkillReplayRecord, reviseSkillReplay, writeNamedSkill } from "../bridge/skills.mjs";
import { compileSkillReplay } from "../src/shared/skill-replay";
import { withRecorderLocation, type StoredRecordingStep } from "../src/shared/skill-recording";

const page = { origin: "https://example.com", path: "/filters" };
const start: StoredRecordingStep = { kind: "navigate", id: "4aa16988-7e4d-41b5-b498-af36e882c963", ...page };
const focus = withRecorderLocation({ kind: "click", role: "textbox", label: "Customer" }, page);
const fill = withRecorderLocation({ kind: "fill", role: "textbox", label: "Customer", example: "nora@example.com" }, page);
const click = withRecorderLocation({ kind: "click", role: "button", label: "Show results" }, page);

describe("recording replay", () => {
  it("keeps ordered action data while requiring a fresh value for the recorded field", () => {
    const recipe = compileSkillReplay({ steps: [start, focus, fill, click], notes: "", truncated: false });
    expect(recipe).toEqual({
      version: 1, ...page,
      steps: [
        { kind: "fill", role: "textbox", label: "Customer" },
        { kind: "click", role: "button", label: "Show results" },
      ],
    });
  });

  it("leaves incomplete, sensitive, multi-page, and approval-requiring workflows in chat", () => {
    const steps = [start, click];
    const normal = { steps, notes: "", truncated: false };
    const changes = [
      { truncated: true },
      { captureWarning: "Last steps were lost." },
      { notes: "Apply an extra condition." },
      { steps: [...steps, withRecorderLocation({ kind: "skipped", reason: "sensitive" }, page)] },
      { steps: [...steps, withRecorderLocation({ kind: "click", role: "button", label: "Save" }, page)] },
      { steps: [...steps, { ...start, path: "/another-page" }] },
    ];
    for (const change of changes) expect(compileSkillReplay({ ...normal, ...change })).toBeUndefined();
  });

  it("loads a local replay only for the matching enabled skill document", () => {
    const root = mkdtempSync(join(tmpdir(), "browser-control-replay-test-"));
    const replay = compileSkillReplay({ steps: [start, click], notes: "", truncated: false });
    const markdown = "---\nname: Filters\ndescription: Show filters.\n---\nClick the button.\n";
    try {
      writeNamedSkill(root, markdown, replay);
      const [skill] = discoverSkillsOnDisk(root).skills;
      expect(readNamedSkillReplay([skill], "Filters")).toEqual(replay);
      expect(() => readNamedSkillReplay([{ ...skill, enabled: false }], "Filters")).toThrow(/no available local replay/);
      writeFileSync(skill.path, markdown + "Another step.\n");
      expect(() => readNamedSkillReplay([skill], "Filters")).toThrow(/no available local replay/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("publishes a replacement final button as a separate revision and rejects stale updates", () => {
    const root = mkdtempSync(join(tmpdir(), "browser-control-skill-revision-"));
    const original = compileSkillReplay({ steps: [start, fill, click], notes: "", truncated: false });
    try {
      writeNamedSkill(root, "---\nname: Filters\ndescription: Show filters.\n---\nClick the button.\n", original);
      const { skills } = discoverSkillsOnDisk(root);
      const { hash, revision } = readNamedSkillReplayRecord(skills, "Filters");
      const request = { name: "Filters", revision, hash, oldLabel: "Show results", label: "Apply filters" };
      expect(reviseSkillReplay(skills, request)).toEqual({ revision: 2 });
      expect(readNamedSkillReplayRecord(skills, "Filters")).toMatchObject({
        revision: 2, replay: { steps: [
          { kind: "fill", label: "Customer" },
          { kind: "click", label: "Apply filters" },
        ] },
      });
      expect(() => reviseSkillReplay(skills, { ...request, label: "Other button" })).toThrow(/changed/);
      const base = join(skills[0].directory, ".replay.json");
      expect(JSON.parse(readFileSync(base, "utf8")).replay).toEqual(original);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

});
