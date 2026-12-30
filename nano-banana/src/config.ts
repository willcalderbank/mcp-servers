export interface Config {
  port: number;
  authToken: string;
  geminiApiKey: string;
  flashModel: string;
  proModel: string;
  outputDir: string;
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
  };
}
