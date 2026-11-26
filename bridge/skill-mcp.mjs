#!/usr/bin/env node
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import { callLocalMcp, localMcpEndpoints } from "./skill-mcp-channel.mjs";

export function serveSkillMcp(home) {
  const protocols = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
  const pending = new Map();
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");

  async function publishedTools(signal) {
    signal.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(abort, 1_000);
    try {
      return (await Promise.all(localMcpEndpoints(home).map(async (endpoint) => {
        try {
          const response = await callLocalMcp(endpoint, "tools/list", {}, controller.signal);
          return (response.tools ?? []).map((tool) => ({ endpoint, tool }));
        } catch { return []; }
      }))).flat();
    } finally {
      signal.removeEventListener("abort", abort);
      clearTimeout(timeout);
    }
  }

  async function dispatch(method, params, signal) {
    if (method === "initialize") {
      return {
        protocolVersion: protocols.includes(params?.protocolVersion) ? params.protocolVersion : protocols[0],
        capabilities: { tools: {} },
        serverInfo: { name: "browser-control-skills", version: "0.1.0" },
      };
    }
    if (method === "ping") return {};
    const tools = await publishedTools(signal);
    signal.throwIfAborted();
    if (method === "tools/list") {
      const counts = new Map();
      for (const { tool } of tools) counts.set(tool.name, (counts.get(tool.name) ?? 0) + 1);
      return { tools: tools.flatMap(({ tool }) => counts.get(tool.name) === 1 ? [tool] : []) };
    }
    const matching = tools.filter(({ tool }) => tool.name === params?.name);
    if (matching.length !== 1) throw new Error("Enable this tool in Browser Control Skills settings and keep its sidebar open.");
    const response = await callLocalMcp(matching[0].endpoint, method, params, signal);
    if (response.error) throw new Error(response.error);
    return { content: [{ type: "text", text: JSON.stringify(response.result) }], structuredContent: response.result };
  }

  input.on("line", (line) => {
    let message;
    try { message = JSON.parse(line); } catch { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } }); return; }
    if (message?.jsonrpc !== "2.0" || typeof message.method !== "string") return;
    const { id, method, params } = message;
    if (id === undefined) {
      if (method === "notifications/cancelled") pending.get(params?.requestId)?.abort();
      return;
    }
    if (!["initialize", "ping", "tools/list", "tools/call"].includes(method)) {
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method unavailable" } });
      return;
    }
    if (pending.has(id)) return;
    const controller = new AbortController();
    pending.set(id, controller);
    void dispatch(method, params, controller.signal).then((result) => {
      if (!controller.signal.aborted) send({ jsonrpc: "2.0", id, result });
    }).catch((error) => {
      if (controller.signal.aborted) return;
      if (method === "tools/call") send({ jsonrpc: "2.0", id, result: {
        isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : "The skill could not run." }],
      } });
      else send({ jsonrpc: "2.0", id, error: { code: -32603, message: "The local MCP request failed." } });
    }).finally(() => pending.delete(id));
  });
  input.on("close", () => { for (const controller of pending.values()) controller.abort(); });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  serveSkillMcp(join(homedir(), process.argv.includes("--pomerado") ? ".codex-sidebar-pomerado" : ".codex-sidebar"));
}
