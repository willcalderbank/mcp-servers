import { GoogleGenAI } from "@google/genai";

export interface InputImage {
  data: string; // base64, no data: prefix
  mimeType: string;
}

export interface GenerateRequest {
  model: string;
  prompt: string;
  images?: InputImage[];
  aspectRatio?: string;
  imageSize?: string;
}

export interface GeneratedImage {
  data: string; // base64
  mimeType: string;
}

export interface GenerateResult {
  images: GeneratedImage[];
  text?: string;
}

export interface ImageGenerator {
  generate(req: GenerateRequest): Promise<GenerateResult>;
}

export class GeminiImageGenerator implements ImageGenerator {
  private ai: GoogleGenAI;
  constructor(apiKey: string) {
    this.ai = new GoogleGenAI({ apiKey });
  }

  async generate(req: GenerateRequest): Promise<GenerateResult> {
    const parts: Array<Record<string, unknown>> = [{ text: req.prompt }];
    for (const img of req.images ?? []) {
      parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
    }
    const imageConfig: Record<string, string> = {};
    if (req.aspectRatio) imageConfig.aspectRatio = req.aspectRatio;
    if (req.imageSize) imageConfig.imageSize = req.imageSize;

    const res = await this.ai.models.generateContent({
      model: req.model,
      contents: [{ role: "user", parts }],
      config: {
        responseModalities: ["IMAGE", "TEXT"],
        ...(Object.keys(imageConfig).length ? { imageConfig } : {}),
      },
    });

    const images: GeneratedImage[] = [];
    let text = "";
    for (const p of res.candidates?.[0]?.content?.parts ?? []) {
      if (p.inlineData?.data) {
        images.push({
          data: p.inlineData.data,
          mimeType: p.inlineData.mimeType ?? "image/png",
        });
      } else if (p.text) {
        text += p.text;
      }
    }
    if (images.length === 0) {
      const reason = res.promptFeedback?.blockReason ?? res.candidates?.[0]?.finishReason;
      throw new Error(
        `No image returned${reason ? ` (reason: ${reason})` : ""}${text ? `: ${text}` : ""}`,
      );
    }
    return { images, text: text || undefined };
  }
}
