// Replay benchmark fixture. Exercises the actual native bridge and extension
// tools and captures their model-facing content, without calling a model.
import { randomUUID } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const scripts = {
  "Show test dashboard results": [
    ["fill", "Customer", { value: "Morgan", mode: "replace" }],
    ["select", "Status", { value: "In progress" }],
    ["check", "Compact view", { checked: true }],
    ["click", "Show results"],
  ],
  "Preview the dense dashboard": [["click", "Preview summary"]],
  "Open the delayed report": [["click", "Show panel"], ["click", "Display summary"]],
};

const input = createInterface({ input: process.stdin });
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const pending = new Map();

async function runTurn(threadId, turnId, prompt) {
  const transcript = [prompt];
  const calls = [];
  const call = async (namespace, tool, args) => {
    const id = randomUUID();
    transcript.push(JSON.stringify({ namespace, tool, arguments: args }));
    calls.push(tool);
    const result = await new Promise((resolve) => {
      pending.set(id, resolve);
      send({ id, method: "item/tool/call", params: { threadId, turnId, callId: id, namespace, tool, arguments: args } });
    });
    const text = result.contentItems[0].text;
    transcript.push(text);
    if (!result.success) throw new Error(text);
    return namespace === "page" ? JSON.parse(text) : text;
  };
  const requireControl = async (label) => {
    const deadline = performance.now() + 1_500;
    let snapshot;
    while (true) {
      snapshot = await call("page", "inspect", { idempotencyKey: randomUUID() });
      const matches = snapshot.elements.filter((entry) => entry.label === label);
      if (matches.length === 1) return matches[0].ref;
      if (snapshot.truncated || performance.now() >= deadline) break;
      await delay(150);
    }
    return null;
  };
  let explanation = "Completed the recorded operations.";
  try {
    const name = Object.keys(scripts).find((skill) => prompt.includes(skill));
    if (!name) throw new Error("Unknown fixture skill.");
    await call("skills", "read", { name });
    for (const [tool, label, args] of scripts[name]) {
      const ref = await requireControl(label);
      if (!ref) throw new Error(`The standard inspection returned no unique reference for ${label}.`);
      await call("page", tool, { ref, ...args, idempotencyKey: randomUUID() });
    }
  } catch (error) {
    explanation = error.message;
  }
  writeFileSync(join(process.env.CODEX_SIDEBAR_HOME, `${threadId}.benchmark.json`), JSON.stringify({ calls, transcript, explanation }));
  send({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
}

input.on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (pending.has(id) && !method) {
    const resolve = pending.get(id);
    pending.delete(id);
    resolve(result);
    return;
  }
  if (id === undefined) return;
  let response = {};
  switch (method) {
    case "initialize":
      response = { userAgent: "browser-control-benchmark/0.162.1" };
      break;
    case "account/read":
      response = { account: { type: "chatgpt", email: "fixture@example.test", planType: null }, requiresOpenaiAuth: false };
      break;
    case "skills/list":
    case "model/list":
      response = { data: [] };
      break;
    case "thread/start":
      response = { thread: { id: randomUUID() }, model: "scripted-browser-tools" };
      break;
    case "thread/resume":
      response = { thread: { id: params.threadId }, model: "scripted-browser-tools" };
      break;
    case "turn/start": {
      const turnId = randomUUID();
      appendFileSync(join(process.env.CODEX_SIDEBAR_HOME, "benchmark-turns.log"), turnId + "\n");
      send({ id, result: { turn: { id: turnId } } });
      send({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      if (params.outputSchema?.properties?.choice) {
        const evidence = JSON.parse(params.input[0].text);
        const match = evidence.buttons.find(({ text }) => ["Apply filters", "Find matches", "Finish lookup"].includes(text));
        const finish = () => {
          send({ method: "item/completed", params: { threadId: params.threadId, turnId, item: {
            type: "agentMessage", text: JSON.stringify({ choice: match?.number ?? 0 }),
          } } });
          send({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } });
        };
        if (match?.text === "Finish lookup") setTimeout(finish, 1_500);
        else finish();
        return;
      }
      void runTurn(params.threadId, turnId, params.input.map((item) => item.text).join("\n"));
      return;
    }
  }
  send({ id, result: response });
});
