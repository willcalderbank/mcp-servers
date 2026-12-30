import { timingSafeEqual } from "node:crypto";
import { basename, join } from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Config } from "./config.js";
import type { ImageGenerator } from "./gemini.js";
import { createServer } from "./tools.js";

function tokenOk(header: string | undefined, token: string): boolean {
  const m = /^Bearer (.+)$/.exec(header ?? "");
  if (!m) return false;
  const a = Buffer.from(m[1]);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createApp(cfg: Config, gen: ImageGenerator) {
  const app = express();
  app.disable("x-powered-by");

  // Coolify healthcheck, unauthenticated, reveals nothing.
  app.get("/health", (_req, res) => res.json({ ok: true }));

  const auth = (req: Request, res: Response, next: NextFunction) => {
    if (!tokenOk(req.headers.authorization, cfg.authToken)) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    next();
  };

  app.get("/files/:name", auth, (req, res) => {
    const name = basename(String(req.params.name));
    if (!/^[0-9a-f-]{36}\.(png|jpg|webp)$/.test(name)) {
      res.status(404).end();
      return;
    }
    res.sendFile(join(cfg.outputDir, name), (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  });

  // Stateless: a fresh server + transport per request, no session to lose on redeploy.
  app.post("/mcp", auth, express.json({ limit: "64mb" }), async (req, res) => {
    const server = createServer(cfg, gen);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("mcp error", err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  });

  const notAllowed = (_req: Request, res: Response) =>
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed" },
      id: null,
    });
  app.get("/mcp", auth, notAllowed);
  app.delete("/mcp", auth, notAllowed);

  return app;
}
