import assert from "node:assert/strict";
import { mkdtemp, readdir } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/app.js";
import type { Config } from "../src/config.js";
import type { GenerateRequest, ImageGenerator } from "../src/gemini.js";

const TOKEN = "test-token-1234567890";
const PNG = Buffer.from("fake-png-bytes").toString("base64");
const calls: GenerateRequest[] = [];
let fail = false;

const fake: ImageGenerator = {
  async generate(req) {
    calls.push(req);
    if (fail) throw new Error("blocked by safety");
    return { images: [{ data: PNG, mimeType: "image/png" }], text: "ok" };
  },
};

let base: string;
let close: () => void;
let outputDir: string;

before(async () => {
  outputDir = await mkdtemp(join(tmpdir(), "nb-"));
  const cfg: Config = {
    port: 0,
    authToken: TOKEN,
    geminiApiKey: "x",
    flashModel: "flash-model",
    proModel: "pro-model",
    outputDir,
  };
  const srv = createApp(cfg, fake).listen(0);
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  close = () => srv.close();
});
after(() => close());

async function client(token = TOKEN) {
  const c = new Client({ name: "t", version: "0" });
  await c.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return c;
}

test("health is open", async () => {
  assert.equal((await fetch(`${base}/health`)).status, 200);
});

test("mcp rejects missing and wrong token", async () => {
  assert.equal((await fetch(`${base}/mcp`, { method: "POST" })).status, 401);
  await assert.rejects(client("wrong-token-wrong-token"));
});

test("lists both tools", async () => {
  const c = await client();
  const names = (await c.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["edit_image", "generate_image"]);
});

test("generate_image returns image, saves file, uses pro by default", async () => {
  calls.length = 0;
  const c = await client();
  const r = await c.callTool({ name: "generate_image", arguments: { prompt: "a banana", aspect_ratio: "16:9" } });
  const content = r.content as Array<{ type: string; data?: string; text?: string }>;
  assert.equal(content[0].type, "image");
  assert.equal(content[0].data, PNG);
  assert.match(content[1].text!, /\/files\/[0-9a-f-]{36}\.png/);
  assert.equal(calls[0].model, "pro-model");
  assert.equal(calls[0].aspectRatio, "16:9");
  assert.equal(calls[0].imageSize, undefined);
  assert.equal((await readdir(outputDir)).length >= 1, true);
});

test("pro model passes image_size; flash drops it", async () => {
  calls.length = 0;
  const c = await client();
  await c.callTool({ name: "generate_image", arguments: { prompt: "x", model: "pro", image_size: "2K" } });
  await c.callTool({ name: "generate_image", arguments: { prompt: "x", model: "flash", image_size: "4K" } });
  assert.equal(calls[0].model, "pro-model");
  assert.equal(calls[0].imageSize, "2K");
  assert.equal(calls[1].model, "flash-model");
  assert.equal(calls[1].imageSize, undefined);
});

test("edit_image forwards input images", async () => {
  calls.length = 0;
  const c = await client();
  const r = await c.callTool({
    name: "edit_image",
    arguments: { prompt: "make it blue", images: [{ data: PNG, mimeType: "image/png" }] },
  });
  assert.notEqual(r.isError, true);
  assert.equal(calls[0].model, "pro-model");
  assert.equal(calls[0].images?.length, 1);
});

test("edit_image rejects non-base64 input", async () => {
  const c = await client();
  const r = await c.callTool({
    name: "edit_image",
    arguments: { prompt: "x", images: [{ data: "data:image/png;base64,AAA", mimeType: "image/png" }] },
  });
  assert.equal(r.isError, true);
});

test("generator failure becomes isError result", async () => {
  fail = true;
  const c = await client();
  const r = await c.callTool({ name: "generate_image", arguments: { prompt: "x" } });
  fail = false;
  assert.equal(r.isError, true);
  assert.match((r.content as Array<{ text: string }>)[0].text, /blocked by safety/);
});

test("files endpoint needs auth and rejects traversal", async () => {
  const name = (await readdir(outputDir))[0];
  assert.equal((await fetch(`${base}/files/${name}`)).status, 401);
  const ok = await fetch(`${base}/files/${name}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.equal(ok.status, 200);
  const bad = await fetch(`${base}/files/..%2F..%2Fetc%2Fpasswd`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.equal(bad.status, 404);
});
