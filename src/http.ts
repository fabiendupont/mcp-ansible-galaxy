import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { toPrometheus } from "./metrics.js";
import { log } from "./logger.js";
import { VERSION } from "./index.js";

const PORT = Number(process.env.MCP_HTTP_PORT) || 8080;
const HOST = process.env.MCP_HTTP_HOST || "::";

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(json);
}

export async function startHttpServer(mcpServer: McpServer): Promise<void> {
  const transports = new Map<string, StreamableHTTPServerTransport>();

  async function handleMcpPost(req: IncomingMessage, res: ServerResponse) {
    const body = JSON.parse(await readBody(req));
    const sessionId = req.headers["mcp-session-id"] as string | undefined;

    if (sessionId && transports.has(sessionId)) {
      await transports.get(sessionId)!.handleRequest(req, res, body);
      return;
    }

    if (!sessionId && isInitializeRequest(body)) {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          transports.set(id, transport);
          log.info("session created", { sessionId: id });
        },
      });

      transport.onclose = () => {
        if (transport.sessionId) {
          transports.delete(transport.sessionId);
          log.info("session closed", { sessionId: transport.sessionId });
        }
      };

      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, body);
      return;
    }

    sendJson(res, 400, {
      jsonrpc: "2.0",
      error: { code: -32000, message: "Bad Request: no valid session ID" },
      id: null,
    });
  }

  async function handleMcpSession(req: IncomingMessage, res: ServerResponse) {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (!sessionId || !transports.has(sessionId)) {
      res.writeHead(400);
      res.end("Invalid or missing session ID");
      return;
    }
    await transports.get(sessionId)!.handleRequest(req, res);
  }

  const httpServer = createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    const path = url.pathname;

    try {
      if (path === "/mcp") {
        if (req.method === "POST") {
          await handleMcpPost(req, res);
        } else if (req.method === "GET" || req.method === "DELETE") {
          await handleMcpSession(req, res);
        } else {
          res.writeHead(405);
          res.end();
        }
      } else if (path === "/healthz" && req.method === "GET") {
        sendJson(res, 200, { status: "ok" });
      } else if (path === "/readyz" && req.method === "GET") {
        sendJson(res, 200, { status: "ready" });
      } else if (path === "/metrics" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" });
        res.end(toPrometheus(VERSION));
      } else {
        res.writeHead(404);
        res.end();
      }
    } catch (e) {
      log.error("HTTP handler error", { path, error: String(e) });
      if (!res.headersSent) {
        sendJson(res, 500, { error: "internal server error" });
      }
    }
  });

  httpServer.listen(PORT, HOST, () => {
    log.info(`HTTP transport listening on ${HOST}:${PORT}`);
  });
}
