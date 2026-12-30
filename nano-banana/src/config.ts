export interface Config {
  port: number;
  authToken: string;
  geminiApiKey: string;
  flashModel: string;
  proModel: string;
  outputDir: string;
  /** Set together to turn on OAuth sign-in. The static token always works. */
  oauth?: { publicUrl: string; password: string };
}

function loadOAuth(env: NodeJS.ProcessEnv): Config["oauth"] {
  const url = env.PUBLIC_URL ?? "";
  const password = env.OAUTH_PASSWORD ?? "";
  if (!url && !password) return undefined;
  if (!url || !password) throw new Error("PUBLIC_URL and OAUTH_PASSWORD must be set together");
  if (password.length < 12) throw new Error("OAUTH_PASSWORD must be at least 12 characters");
  if (!URL.canParse(url)) throw new Error("PUBLIC_URL must be a URL like https://example.com/nano-banana");
  const u = new URL(url);
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) throw new Error("PUBLIC_URL must use https");
  if (u.search || u.hash || u.username || u.password) throw new Error("PUBLIC_URL must be a plain URL");
  const path = u.pathname.replace(/\/+$/, "");
  if (path.endsWith("/mcp")) throw new Error("PUBLIC_URL must not include /mcp");
  return { publicUrl: u.origin + path, password };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const authToken = env.MCP_AUTH_TOKEN ?? "";
  const geminiApiKey = env.GEMINI_API_KEY ?? "";
  if (authToken.length < 16) {
    throw new Error("MCP_AUTH_TOKEN is required and must be at least 16 characters");
  }
  if (!geminiApiKey) {
    throw new Error("GEMINI_API_KEY is required");
  }
  return {
    port: Number(env.PORT ?? 3000),
    authToken,
    geminiApiKey,
    flashModel: env.NANO_BANANA_MODEL ?? "gemini-2.5-flash-image",
    proModel: env.NANO_BANANA_PRO_MODEL ?? "gemini-3-pro-image-preview",
    outputDir: env.OUTPUT_DIR ?? "/data/images",
    oauth: loadOAuth(env),
  };
}
