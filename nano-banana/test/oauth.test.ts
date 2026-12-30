import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/app.js";
import { loadConfig, type Config } from "../src/config.js";
import { redirectAllowed } from "../src/oauth.js";

const TOKEN = "test-token-1234567890";
const PASSWORD = "correct horse battery";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const gen = { generate: async () => ({ images: [] }) };
let srv: Server;
let base: string;
let cfg: Config;

const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");

const newApp = () => createApp(cfg, gen);
let handler: ReturnType<typeof newApp>;

// A new app per test resets rate limits, and stands in for a redeploy.
const redeploy = () => { handler = newApp(); };

before(async () => {
  srv = createServer((req, res) => handler(req, res));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  cfg = {
    port: 0, authToken: TOKEN, geminiApiKey: "x", flashModel: "f", proModel: "p", outputDir: "/tmp",
    oauth: { publicUrl: base, password: PASSWORD },
  };
});
after(() => srv.close());

const register = (redirect = CALLBACK) =>
  fetch(`${base}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris: [redirect], client_name: "Claude" }),
  });
const form = (path: string, body: Record<string, string>) =>
  fetch(`${base}${path}`, { method: "POST", body: new URLSearchParams(body), redirect: "manual" });

async function ticketFor(clientId: string, extra: Record<string, string> = {}) {
  const q = new URLSearchParams({
    client_id: clientId, redirect_uri: CALLBACK, response_type: "code", code_challenge: challenge,
    code_challenge_method: "S256", state: "st&<1>", resource: `${base}/mcp`, ...extra,
  });
  const res = await fetch(`${base}/authorize?${q}`, { redirect: "manual" });
  const html = await res.text();
  return { res, html, ticket: /name="ticket" value="([^"]+)"/.exec(html)?.[1] ?? "" };
}
async function signIn() {
  const { client_id } = (await (await register()).json()) as { client_id: string };
  const { ticket } = await ticketFor(client_id);
  const res = await form("/login", { ticket, password: PASSWORD });
  assert.equal(res.status, 303);
  const to = new URL(res.headers.get("location")!);
  return { client_id, to, code: to.searchParams.get("code")! };
}
const exchange = (client_id: string, code: string, extra: Record<string, string> = {}) =>
  form("/token", {
    grant_type: "authorization_code", client_id, code, code_verifier: verifier,
    redirect_uri: CALLBACK, resource: `${base}/mcp`, ...extra,
  });
const refresh = (client_id: string, refresh_token: string) =>
  form("/token", { grant_type: "refresh_token", client_id, refresh_token });
async function listTools(token: string) {
  const c = new Client({ name: "t", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  return (await c.listTools()).tools.length;
}

test("401 leads to discovery metadata", async () => {
  redeploy();
  const res = await fetch(`${base}/mcp`, { method: "POST" });
  assert.equal(res.status, 401);
  const url = /resource_metadata="([^"]+)"/.exec(res.headers.get("www-authenticate")!)![1];
  const prm = (await (await fetch(url)).json()) as { resource: string; authorization_servers: string[] };
  assert.equal(prm.resource, `${base}/mcp`);
  const as = (await (await fetch(new URL("/.well-known/oauth-authorization-server", prm.authorization_servers[0]))).json()) as Record<string, unknown>;
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
  assert.equal(as.registration_endpoint, `${base}/register`);
});

test("full sign-in reaches the tools, survives a redeploy, and the static token still works", async () => {
  redeploy();
  const { client_id, to, code } = await signIn();
  assert.equal(to.origin + to.pathname, CALLBACK);
  assert.equal(to.searchParams.get("state"), "st&<1>");
  const t = (await (await exchange(client_id, code)).json()) as { access_token: string; refresh_token: string };
  assert.equal(await listTools(t.access_token), 2);
  assert.equal(await listTools(TOKEN), 2);
  redeploy();
  assert.equal(await listTools(t.access_token), 2);
  assert.equal((await refresh(client_id, t.refresh_token)).status, 200);
});

test("codes and refresh tokens are single use", async () => {
  redeploy();
  const { client_id, code } = await signIn();
  const t = (await (await exchange(client_id, code)).json()) as { refresh_token: string };
  assert.equal((await exchange(client_id, code)).status, 400);
  assert.equal((await refresh(client_id, t.refresh_token)).status, 200);
  assert.equal((await refresh(client_id, t.refresh_token)).status, 400);
});

test("code is bound to PKCE, redirect, client and resource", async () => {
  redeploy();
  const { client_id, code } = await signIn();
  const other = ((await (await register("http://localhost:1/callback")).json()) as { client_id: string }).client_id;
  assert.equal((await exchange(client_id, code, { code_verifier: "x".repeat(43) })).status, 400);
  assert.equal((await exchange(client_id, code, { redirect_uri: "http://localhost:1/callback" })).status, 400);
  assert.equal((await exchange(other, code)).status, 400);
  assert.equal((await exchange(client_id, code, { resource: "https://evil.example/mcp" })).status, 400);
  assert.equal((await exchange(client_id, code)).status, 200);
});

test("other token kinds, tampering and changed passwords are rejected as bearer tokens", async () => {
  redeploy();
  const { client_id, code } = await signIn();
  const t = (await (await exchange(client_id, code)).json()) as { access_token: string; refresh_token: string };
  const post = (token: string) =>
    fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
  const [kind, body, sig] = t.access_token.split(".");
  const forged = Buffer.from(JSON.stringify({ clientId: "x", exp: 9e9 })).toString("base64url");
  for (const bad of [client_id, code, t.refresh_token, `${kind}.${forged}.${sig}`, `${kind}.${body}.`, "a.b.c"]) {
    assert.equal((await post(bad)).status, 401);
  }
  const old = cfg;
  cfg = { ...cfg, oauth: { ...cfg.oauth!, password: "a different password" } };
  redeploy();
  assert.equal((await post(t.access_token)).status, 401);
  cfg = old;
});

test("only Claude callbacks can register", async () => {
  redeploy();
  assert.equal((await register("https://evil.example/cb")).status, 400);
  assert.equal((await register("http://localhost:3118/callback")).status, 201);
  for (const bad of [
    "https://claude.ai.evil.example/api/mcp/auth_callback", "https://claude.ai/other", "http://localhost.evil.example/callback",
    "http://localhost@evil.example/callback", "javascript:alert(1)", "http://localhost:1/callback#x",
  ]) assert.equal(redirectAllowed(bad), false, bad);
});

test("wrong password gives no code, and repeated guesses are limited", async () => {
  redeploy();
  const { client_id } = (await (await register()).json()) as { client_id: string };
  const { ticket, res } = await ticketFor(client_id);
  assert.match(res.headers.get("content-security-policy")!, /frame-ancestors 'none'/);
  for (let i = 0; i < 10; i++) {
    const r = await form("/login", { ticket, password: "nope" });
    assert.equal(r.status, 401);
    assert.equal(r.headers.get("location"), null);
  }
  assert.equal((await form("/login", { ticket, password: PASSWORD })).status, 429);
});

test("oauth config is validated, and off by default", () => {
  const env = { MCP_AUTH_TOKEN: TOKEN, GEMINI_API_KEY: "x" };
  assert.equal(loadConfig(env).oauth, undefined);
  assert.throws(() => loadConfig({ ...env, PUBLIC_URL: "https://a.example" }), /together/);
  assert.throws(() => loadConfig({ ...env, PUBLIC_URL: "https://a.example", OAUTH_PASSWORD: "short" }), /12/);
  assert.throws(() => loadConfig({ ...env, PUBLIC_URL: "http://a.example", OAUTH_PASSWORD: PASSWORD }), /https/);
  assert.throws(() => loadConfig({ ...env, PUBLIC_URL: "https://a.example/x/mcp", OAUTH_PASSWORD: PASSWORD }), /not include/);
  assert.equal(loadConfig({ ...env, PUBLIC_URL: "https://a.example/x/", OAUTH_PASSWORD: PASSWORD }).oauth?.publicUrl, "https://a.example/x");
  assert.equal(loadConfig({ ...env, PUBLIC_URL: "https://a.example/", OAUTH_PASSWORD: PASSWORD }).oauth?.publicUrl, "https://a.example");
});

// Stand-in for a reverse proxy: only the app's two addresses are routed, everything else is a 503.
for (const strip of [true, false]) {
  test(`SDK client signs in under a path (proxy strips prefix: ${strip})`, async () => {
    const prefixes = ["/.well-known/oauth-authorization-server/nano-banana", "/nano-banana"];
    let app: ReturnType<typeof createApp>;
    const proxy = createServer((req, res) => {
      const hit = prefixes.find((p) => req.url!.split("?")[0] === p || req.url!.startsWith(`${p}/`));
      if (!hit) return void res.writeHead(503).end();
      if (strip) req.url = req.url!.slice(hit.length).replace(/^(?!\/)/, "/");
      app(req, res);
    });
    await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
    try {
      const publicUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}/nano-banana`;
      app = createApp({ ...cfg, oauth: { publicUrl, password: PASSWORD } }, gen);
      assert.equal((await fetch(`${publicUrl}/health`)).status, 200);

      const serverUrl = new URL(`${publicUrl}/mcp`);
      let info: any, tokens: any, saved = "", code = "";
      const provider: OAuthClientProvider = {
        redirectUrl: "http://localhost:3118/callback",
        clientMetadata: { redirect_uris: ["http://localhost:3118/callback"], token_endpoint_auth_method: "none" },
        clientInformation: () => info,
        saveClientInformation: (i) => { info = i; },
        tokens: () => tokens,
        saveTokens: (t) => { tokens = t; },
        saveCodeVerifier: (v) => { saved = v; },
        codeVerifier: () => saved,
        async redirectToAuthorization(url) {
          const html = await (await fetch(url)).text();
          const action = /action="([^"]+)"/.exec(html)![1];
          const ticket = /name="ticket" value="([^"]+)"/.exec(html)![1];
          assert.equal(action, `${publicUrl}/login`);
          const res = await fetch(action, { method: "POST", body: new URLSearchParams({ ticket, password: PASSWORD }), redirect: "manual" });
          code = new URL(res.headers.get("location")!).searchParams.get("code")!;
        },
      };
      const transport = new StreamableHTTPClientTransport(serverUrl, { authProvider: provider });
      await assert.rejects(new Client({ name: "t", version: "0" }).connect(transport));
      await transport.finishAuth(code);
      const c = new Client({ name: "t", version: "0" });
      await c.connect(new StreamableHTTPClientTransport(serverUrl, { authProvider: provider }));
      assert.equal((await c.listTools()).tools.length, 2);
      await c.close();

      // A rejected access token makes the client refresh by itself.
      const oldRefresh = tokens.refresh_token;
      tokens = { ...tokens, access_token: "access.stale.token" };
      const again = new Client({ name: "t", version: "0" });
      await again.connect(new StreamableHTTPClientTransport(serverUrl, { authProvider: provider }));
      assert.equal((await again.listTools()).tools.length, 2);
      assert.notEqual(tokens.refresh_token, oldRefresh);
      await again.close();
    } finally {
      proxy.closeAllConnections();
      proxy.close();
    }
  });
}
