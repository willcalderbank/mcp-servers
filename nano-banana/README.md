# nano-banana-mcp

Remote MCP server (Streamable HTTP) for Gemini image generation, "Nano Banana".

## Tools
- `generate_image`: prompt, optional `aspect_ratio`, `model` (`pro` by default, or `flash`), `image_size` (pro only).
- `edit_image`: same, plus 1-6 base64 `images` to edit or combine.

Results return the image inline and are saved to `OUTPUT_DIR`. Saved files are served at `/files/<id>` with the bearer token.

## Deploy on Coolify
1. New resource, Dockerfile build from this repo.
2. Env vars: `GEMINI_API_KEY`, `MCP_AUTH_TOKEN` (see `.env.example`).
3. Port 3000. Add a persistent volume at `/data/images` (optional).
4. Health check path: `/health`.

## Connect
- Claude Code: `claude mcp add --transport http nano-banana https://YOUR-DOMAIN/mcp --header "Authorization: Bearer YOUR_TOKEN"`
- Endpoint: `POST /mcp`, header `Authorization: Bearer <MCP_AUTH_TOKEN>`.

## Dev
`npm test` runs against a fake generator, no API key needed.
`npm run dev` needs both env vars.

## Notes
- Stateless: no sessions, safe to redeploy and scale.
- Fails to start without both env vars.
- Model IDs are env-configurable since Google renames previews.
