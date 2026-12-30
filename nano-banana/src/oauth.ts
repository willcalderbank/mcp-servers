import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import express, { type Request, type Response, type Router } from "express";
import { rateLimit } from "express-rate-limit";
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidTargetError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import { authorizationHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/authorize.js";
import { metadataHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/metadata.js";
import { clientRegistrationHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/register.js";
import { tokenHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/token.js";
import type { OAuthClientInformationFull, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

// Stateless OAuth for a single owner: client IDs, codes and tokens are all signed blobs,
// so sign-ins survive a redeploy without a database. Changing either secret revokes everything.

const SCOPE = "images";
const LOGIN_TTL = 10 * 60;
const CODE_TTL = 60;
const ACCESS_TTL = 60 * 60;
const REFRESH_TTL = 90 * 24 * 60 * 60;
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

type Kind = "client" | "login" | "code" | "access" | "refresh";
interface Claims {
  exp?: number;
  jti?: string;
  clientId?: string;
  redirectUri?: string;
  redirectUris?: string[];
  challenge?: string;
  state?: string;
  iat?: number;
}

const now = () => Math.floor(Date.now() / 1000);

export function safeEqual(a: string, b: string): boolean {
  const hash = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(hash(a), hash(b));
}

// Only Claude may receive a code: its hosted callback, or Claude Code on the user's own machine.
export function redirectAllowed(uri: string): boolean {
  if (uri === CLAUDE_CALLBACK) return true;
  if (!URL.canParse(uri)) return false;
  const u = new URL(uri);
  return (
    u.protocol === "http:" &&
    (u.hostname === "localhost" || u.hostname === "127.0.0.1") &&
    u.pathname === "/callback" &&
    !u.username &&
    !u.password &&
    !u.search &&
    !u.hash
  );
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function sendLogin(res: Response, action: string, ticket: string, redirectUri: string, error?: string) {
  const nonce = randomBytes(16).toString("base64");
  const target = redirectUri === CLAUDE_CALLBACK ? "claude.ai" : "Claude Code on this computer";
  // No form-action here: browsers apply it to the redirect back to Claude and would block it.
  res.set({
    "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  });
  res.status(error ? 401 : 200).type("html").send(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect nano-banana</title>
<style nonce="${nonce}">
:root { color-scheme: light dark; font: 16px/1.5 system-ui, sans-serif }
body { max-width: 22rem; margin: 15vh auto; padding: 0 1rem }
label, input, button { display: block; width: 100%; box-sizing: border-box; font: inherit }
input, button { padding: .6rem; margin-top: .4rem }
button { margin-top: 1rem }
</style>
<h1>nano-banana</h1>
<p>Sign in to let <strong>${escapeHtml(target)}</strong> create images.</p>
${error ? `<p role="alert"><strong>${escapeHtml(error)}</strong></p>` : ""}
<form method="post" action="${escapeHtml(action)}">
<input type="hidden" name="ticket" value="${escapeHtml(ticket)}">
<label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
<button>Connect</button>
</form>
</html>`);
}

export interface OAuthOptions {
  publicUrl: string;
  password: string;
  authToken: string;
}

export function createOAuth(opts: OAuthOptions) {
  const { publicUrl } = opts; // no trailing slash, may include a path such as /nano-banana
  const basePath = new URL(publicUrl).pathname.replace(/\/$/, "");
  const loginUrl = `${publicUrl}/login`;
  const resourceUrl = new URL(`${publicUrl}/mcp`);
  const key = createHmac("sha256", opts.authToken).update(`nano-banana-oauth-v1\0${opts.password}`).digest();
  const used = new Map<string, number>(); // jti -> expiry

  const mac = (body: string) => createHmac("sha256", key).update(body).digest("base64url");

  function sign(kind: Kind, claims: Claims): string {
    const body = `${kind}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}`;
    return `${body}.${mac(body)}`;
  }

  function open(kind: Kind, value: string): Claims | undefined {
    const parts = value.split(".");
    if (parts.length !== 3 || parts[0] !== kind) return undefined;
    if (!safeEqual(parts[2], mac(`${parts[0]}.${parts[1]}`))) return undefined;
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString()) as Claims;
    if (claims.exp !== undefined && claims.exp <= now()) return undefined;
    return claims;
  }

  function consume(claims: Claims): boolean {
    for (const [jti, exp] of used) if (exp <= now()) used.delete(jti);
    if (!claims.jti || used.has(claims.jti)) return false;
    used.set(claims.jti, claims.exp!);
    return true;
  }

  function checkResource(resource?: URL) {
    if (resource && resource.href.replace(/\/$/, "") !== resourceUrl.href) {
      throw new InvalidTargetError("Unknown resource");
    }
  }

  function issue(clientId: string): OAuthTokens {
    return {
      access_token: sign("access", { clientId, exp: now() + ACCESS_TTL }),
      token_type: "bearer",
      expires_in: ACCESS_TTL,
      scope: SCOPE,
      refresh_token: sign("refresh", { clientId, jti: randomUUID(), exp: now() + REFRESH_TTL }),
    };
  }

  function openGrant(kind: "code" | "refresh", client: OAuthClientInformationFull, value: string): Claims {
    const claims = open(kind, value);
    if (!claims || claims.clientId !== client.client_id) throw new InvalidGrantError("Invalid or expired grant");
    return claims;
  }

  const provider: OAuthServerProvider = {
    clientsStore: {
      getClient(clientId) {
        const c = open("client", clientId);
        if (!c?.redirectUris) return undefined;
        return {
          client_id: clientId,
          client_id_issued_at: c.iat,
          redirect_uris: c.redirectUris,
          token_endpoint_auth_method: "none",
        };
      },
      registerClient(client) {
        const redirectUris = client.redirect_uris.map(String);
        if (redirectUris.length < 1 || redirectUris.length > 4 || !redirectUris.every(redirectAllowed)) {
          throw new InvalidClientMetadataError("redirect_uris must be Claude callback URLs");
        }
        const iat = now();
        return {
          client_id: sign("client", { redirectUris, iat }),
          client_id_issued_at: iat,
          client_name: client.client_name,
          redirect_uris: redirectUris,
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none", // public client, PKCE is mandatory
        };
      },
    },

    async authorize(client, params: AuthorizationParams, res) {
      checkResource(params.resource);
      const ticket = sign("login", {
        clientId: client.client_id,
        redirectUri: params.redirectUri,
        challenge: params.codeChallenge,
        state: params.state,
        exp: now() + LOGIN_TTL,
      });
      sendLogin(res, loginUrl, ticket, params.redirectUri);
    },

    async challengeForAuthorizationCode(client, code) {
      return openGrant("code", client, code).challenge!;
    },

    async exchangeAuthorizationCode(client, code, _verifier, redirectUri, resource) {
      const claims = openGrant("code", client, code);
      if (redirectUri !== claims.redirectUri) throw new InvalidGrantError("redirect_uri does not match");
      checkResource(resource);
      if (!consume(claims)) throw new InvalidGrantError("Code already used");
      return issue(client.client_id);
    },

    async exchangeRefreshToken(client, refreshToken, _scopes, resource) {
      const claims = openGrant("refresh", client, refreshToken);
      checkResource(resource);
      if (!consume(claims)) throw new InvalidGrantError("Refresh token already used");
      return issue(client.client_id);
    },

    async verifyAccessToken(token) {
      const claims = open("access", token);
      if (!claims) throw new InvalidTokenError("Invalid or expired token");
      return { token, clientId: claims.clientId!, scopes: [SCOPE], expiresAt: claims.exp, resource: resourceUrl };
    },
  };

  const router: Router = express.Router();
  const issuer = basePath ? publicUrl : `${publicUrl}/`;
  const serverMetadata = metadataHandler({
    issuer,
    authorization_endpoint: `${publicUrl}/authorize`,
    token_endpoint: `${publicUrl}/token`,
    registration_endpoint: `${publicUrl}/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [SCOPE],
  });
  const resourcePath = "/.well-known/oauth-protected-resource/mcp";
  router.use("/authorize", authorizationHandler({ provider }));
  router.use("/token", tokenHandler({ provider }));
  router.use("/register", clientRegistrationHandler({ clientsStore: provider.clientsStore }));
  router.use(
    resourcePath,
    metadataHandler({
      resource: resourceUrl.href,
      authorization_servers: [issuer],
      scopes_supported: [SCOPE],
      resource_name: "nano-banana",
    }),
  );
  // Under a path, clients look for this at the domain root: /.well-known/oauth-authorization-server/<path>.
  // Coolify strips the whole matched prefix by default, so that request can arrive here as "/".
  router.use(`/.well-known/oauth-authorization-server${basePath}`, serverMetadata);
  if (basePath) router.get("/", serverMetadata);
  router.post(
    "/login",
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 10,
      skipSuccessfulRequests: true,
      standardHeaders: true,
      legacyHeaders: false,
      message: "Too many attempts. Try again in 15 minutes.",
    }),
    express.urlencoded({ extended: false, limit: "16kb" }),
    (req: Request, res: Response) => {
      const { ticket, password } = (req.body ?? {}) as Record<string, unknown>;
      const claims = typeof ticket === "string" ? open("login", ticket) : undefined;
      if (!claims) {
        res.status(400).type("text").send("This sign-in has expired. Go back to Claude and connect again.");
        return;
      }
      if (typeof password !== "string" || !safeEqual(password, opts.password)) {
        sendLogin(res, loginUrl, ticket as string, claims.redirectUri!, "Wrong password.");
        return;
      }
      const target = new URL(claims.redirectUri!);
      target.searchParams.set(
        "code",
        sign("code", {
          clientId: claims.clientId,
          redirectUri: claims.redirectUri,
          challenge: claims.challenge,
          jti: randomUUID(),
          exp: now() + CODE_TTL,
        }),
      );
      if (claims.state !== undefined) target.searchParams.set("state", claims.state);
      res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
      res.redirect(303, target.href);
    },
  );

  return {
    router,
    basePath,
    accepts: (token: string) => open("access", token) !== undefined,
    challenge: `Bearer resource_metadata="${publicUrl}${resourcePath}", scope="${SCOPE}"`,
  };
}
