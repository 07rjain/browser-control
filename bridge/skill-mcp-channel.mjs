import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { lstatSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const PREFIX = ".skill-mcp-";
const REQUEST_LIMIT = 16_384;
const TIMEOUT_MS = 50_000;

function sameToken(actual, expected) {
  if (typeof actual !== "string" || actual.length !== expected.length) return false;
  const bytes = Buffer.from(actual);
  const secret = Buffer.from(expected);
  return bytes.length === secret.length && timingSafeEqual(bytes, secret);
}

export function createSkillMcpChannel(home, forward, cancel) {
  let session;
  function close(sessionId) {
    if (!session || (sessionId && session.id !== sessionId)) return;
    const active = session;
    session = undefined;
    try { rmSync(active.discovery, { force: true }); } catch { /* An unreachable descriptor is ignored by clients. */ }
    active.server.close();
    for (const [id, pending] of active.pending) {
      pending({ error: "The sidebar ended this MCP session." });
      cancel(active.id, id);
    }
    active.server.closeAllConnections();
  }

  async function open({ sessionId, tool }) {
    if (session || typeof sessionId !== "string" || !/^[a-f0-9-]{36}$/i.test(sessionId) || !/^[a-z][a-z0-9_]{0,47}$/.test(tool?.name ?? "")) {
      throw new Error("Finish the existing skill session before enabling an MCP tool.");
    }
    const token = randomBytes(32).toString("hex");
    const pending = new Map();
    const discovery = join(home, `${PREFIX}${sessionId}.json`);
    const server = createServer({ requestTimeout: 8_000, headersTimeout: 5_000 }, async (req, res) => {
      const port = server.address()?.port;
      if (req.method !== "POST" || req.url !== "/rpc" || req.headers.host !== `127.0.0.1:${port}`
        || !sameToken(req.headers.authorization, `Bearer ${token}`)) {
        res.writeHead(404).end();
        return;
      }
      const respond = (payload) => {
        if (!res.destroyed && !res.writableEnded) res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(payload));
      };
      try {
        const data = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > REQUEST_LIMIT) { res.writeHead(413).end(); return; }
          data.push(chunk);
        }
        const request = JSON.parse(Buffer.concat(data));
        if (session?.id !== sessionId) return respond({ error: "The MCP session has closed." });
        if (request.method === "tools/list") return respond({ tools: [tool] });
        if (request.method !== "tools/call" || request.params?.name !== tool.name) return respond({ error: "This MCP tool is unavailable." });
        if (pending.size) return respond({ error: "A skill call is already running." });
        const id = randomUUID();
        const finish = (reply) => {
          clearTimeout(timeout);
          pending.delete(id);
          respond(reply);
        };
        const timeout = setTimeout(() => {
          finish({ error: "The skill call timed out." });
          cancel(sessionId, id);
        }, TIMEOUT_MS);
        pending.set(id, finish);
        res.once("close", () => {
          if (res.writableEnded || !pending.delete(id)) return;
          clearTimeout(timeout);
          cancel(sessionId, id);
        });
        forward({ id, sessionId, args: request.params.arguments ?? {} });
      } catch {
        respond({ error: "The local MCP request was invalid." });
      }
    });
    server.on("error", () => close(sessionId));
    session = { id: sessionId, server, pending, discovery };
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen({ port: 0, host: "127.0.0.1" }, resolve);
      });
      if (session?.id !== sessionId) {
        server.close();
        throw new Error("The local MCP session was closed.");
      }
      writeFileSync(discovery, JSON.stringify({ port: server.address().port, token }), { mode: 0o600, flag: "wx" });
    } catch (error) {
      close(sessionId);
      throw error;
    }
  }

  function reply({ sessionId, id, result, error }) {
    if (session?.id === sessionId) session.pending.get(id)?.(error ? { error } : { result });
  }

  function hasCall(sessionId, id) {
    return session?.id === sessionId && session.pending.has(id);
  }

  function stopCall(sessionId, id) {
    if (hasCall(sessionId, id)) session.pending.get(id)({ error: "Skill call stopped." });
  }

  return { open, close, reply, hasCall, stopCall };
}

export function localMcpEndpoints(home) {
  try {
    return readdirSync(home).filter((file) => /^\.skill-mcp-[a-f0-9-]{36}\.json$/i.test(file)).slice(-20).flatMap((file) => {
      try {
        const path = join(home, file);
        const info = lstatSync(path);
        if (!info.isFile() || info.size > 512) return [];
        const { port, token } = JSON.parse(readFileSync(path, "utf8"));
        return Number.isInteger(port) && port > 0 && port <= 65535 && typeof token === "string" && /^[a-f0-9]{64}$/.test(token)
          ? [{ port, token }] : [];
      } catch { return []; }
    });
  } catch {
    return [];
  }
}

export async function callLocalMcp({ port, token }, method, params, signal) {
  const response = await fetch(`http://127.0.0.1:${port}/rpc`, {
    method: "POST", redirect: "error", signal,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ method, params }),
  });
  if (!response.ok) throw new Error("The sidebar's MCP connection is unavailable.");
  return response.json();
}
