import { basename, join } from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Config } from "./config.js";
import type { ImageGenerator } from "./gemini.js";
import { createOAuth, safeEqual } from "./oauth.js";
import { createServer } from "./tools.js";

export function createApp(cfg: Config, gen: ImageGenerator) {
  const app = express();
  app.disable("x-powered-by");
  const routes = express.Router();

  // Health check, unauthenticated, reveals nothing.
  routes.get("/health", (_req, res) => res.json({ ok: true }));

  const oauth = cfg.oauth && createOAuth({ ...cfg.oauth, authToken: cfg.authToken });
  if (oauth) {
    app.set("trust proxy", 1); // one reverse proxy in front, so rate limits see the real client IP
    routes.use(oauth.router);
  }

  const auth = (req: Request, res: Response, next: NextFunction) => {
    const token = /^Bearer (.+)$/i.exec(req.headers.authorization ?? "")?.[1];
    if (!token || !(safeEqual(token, cfg.authToken) || oauth?.accepts(token))) {
      if (oauth) res.set("WWW-Authenticate", oauth.challenge);
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    next();
  };

  routes.get("/files/:name", auth, (req, res) => {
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
  routes.post("/mcp", auth, express.json({ limit: "64mb" }), async (req, res) => {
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
  routes.get("/mcp", auth, notAllowed);
  routes.delete("/mcp", auth, notAllowed);

  app.use(routes);
  // Also answer under the public path, in case the proxy does not strip it.
  if (oauth?.basePath) app.use(oauth.basePath, routes);
  return app;
}
