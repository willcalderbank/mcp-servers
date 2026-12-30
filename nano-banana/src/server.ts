import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { GeminiImageGenerator } from "./gemini.js";

const cfg = loadConfig();
const app = createApp(cfg, new GeminiImageGenerator(cfg.geminiApiKey));
app.listen(cfg.port, "0.0.0.0", () => {
  console.log(`nano-banana-mcp listening on :${cfg.port}`);
});
