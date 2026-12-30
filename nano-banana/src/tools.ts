import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Config } from "./config.js";
import type { ImageGenerator, InputImage } from "./gemini.js";

const ASPECT_RATIOS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"] as const;
const MAX_INPUT_IMAGES = 6;
const MAX_INPUT_BYTES = 10 * 1024 * 1024; // decoded, per image
const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

const modelField = z
  .enum(["flash", "pro"])
  .default("pro")
  .describe("pro (default) = Nano Banana Pro (best quality, text rendering, 2K/4K). flash = Nano Banana (faster, cheaper).");
const aspectField = z.enum(ASPECT_RATIOS).optional().describe("Output aspect ratio. Default 1:1.");
const sizeField = z
  .enum(["1K", "2K", "4K"])
  .optional()
  .describe("Output resolution. Only applies to model=pro.");

const inputImage = z.object({
  data: z.string().describe("Base64 image data, no data: prefix"),
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
});

export function validateInputImages(images: InputImage[]): void {
  for (const img of images) {
    if (!/^[A-Za-z0-9+/]+=*$/.test(img.data)) throw new Error("Input image is not valid base64");
    const bytes = Math.floor((img.data.length * 3) / 4);
    if (bytes > MAX_INPUT_BYTES) throw new Error("Input image exceeds 10 MB");
  }
}

export function createServer(cfg: Config, gen: ImageGenerator): McpServer {
  const server = new McpServer({ name: "nano-banana", version: "0.1.0" });

  async function run(args: {
    prompt: string;
    model: "flash" | "pro";
    aspect_ratio?: string;
    image_size?: string;
    images?: InputImage[];
  }) {
    try {
      if (args.images?.length) validateInputImages(args.images);
      const result = await gen.generate({
        model: args.model === "pro" ? cfg.proModel : cfg.flashModel,
        prompt: args.prompt,
        images: args.images,
        aspectRatio: args.aspect_ratio,
        imageSize: args.model === "pro" ? args.image_size : undefined,
      });
      await mkdir(cfg.outputDir, { recursive: true });
      const content: Array<
        { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
      > = [];
      const names: string[] = [];
      for (const img of result.images) {
        const name = `${randomUUID()}.${EXT[img.mimeType] ?? "png"}`;
        await writeFile(join(cfg.outputDir, name), Buffer.from(img.data, "base64"));
        names.push(name);
        content.push({ type: "image", data: img.data, mimeType: img.mimeType });
      }
      content.push({
        type: "text",
        text:
          `Generated ${names.length} image(s). Files: ${names.map((n) => `/files/${n}`).join(", ")}` +
          (result.text ? `\nModel note: ${result.text}` : ""),
      });
      return { content };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text" as const, text: `Image generation failed: ${(err as Error).message}` }],
      };
    }
  }

  server.registerTool(
    "generate_image",
    {
      title: "Generate image",
      description:
        "Create an image from a text prompt with Nano Banana (Gemini image model). Describe the scene fully: subject, style, lighting, composition.",
      inputSchema: {
        prompt: z.string().min(1).max(8000),
        model: modelField,
        aspect_ratio: aspectField,
        image_size: sizeField,
      },
    },
    (a) => run(a),
  );

  server.registerTool(
    "edit_image",
    {
      title: "Edit or combine images",
      description:
        "Edit, restyle or combine 1-6 supplied images using a text instruction. Pass images as base64.",
      inputSchema: {
        prompt: z.string().min(1).max(8000),
        images: z.array(inputImage).min(1).max(MAX_INPUT_IMAGES),
        model: modelField,
        aspect_ratio: aspectField,
        image_size: sizeField,
      },
    },
    (a) => run(a),
  );

  return server;
}
