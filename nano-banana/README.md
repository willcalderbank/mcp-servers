# nano-banana

A self-hosted MCP server that lets Claude generate and edit images with Google's Gemini image models, known as "Nano Banana".

- Works with claude.ai, the Claude apps and Claude Code, over Streamable HTTP.
- Sign in with a password (OAuth), or use a fixed bearer token.
- No database. Sign-ins survive a redeploy.

You bring your own [Gemini API key](https://aistudio.google.com/apikey). Google may charge you for each image, and this server has no spending limit, so set a budget on Google's side.

## Tools

| Tool | What it does |
|---|---|
| `generate_image` | Creates an image from a text prompt |
| `edit_image` | Edits, restyles or combines 1 to 6 images (PNG, JPEG or WebP, up to 10 MB each, as base64) |

Both take the same options:

| Option | Values | Default |
|---|---|---|
| `prompt` | Up to 8,000 characters | Required |
| `model` | `pro` (best quality) or `flash` (faster, cheaper) | `pro` |
| `aspect_ratio` | `1:1`, `2:3`, `3:2`, `3:4`, `4:3`, `4:5`, `5:4`, `9:16`, `16:9`, `21:9` | Chosen by the model |
| `image_size` | `1K`, `2K` or `4K`, on `pro` only | Chosen by the model |

Images come back in the reply. A copy is saved on the server and can be fetched from `/files/<name>` with the same authorization as `/mcp`.

## Quick start

From this folder, copy the example settings:

```bash
cp .env.example .env
```

Fill in `GEMINI_API_KEY` and `MCP_AUTH_TOKEN`. This makes a good token:

```bash
openssl rand -hex 32
```

Build and run it:

```bash
docker build -t nano-banana .
```

```bash
docker run --rm -p 3000:3000 --env-file .env -v nano-banana-images:/data/images nano-banana
```

`http://localhost:3000/health` should return `{"ok":true}`.

## Settings

| Variable | Required | What it is |
|---|---|---|
| `GEMINI_API_KEY` | Yes | Your Gemini API key |
| `MCP_AUTH_TOKEN` | Yes | Fixed bearer token, at least 16 characters. Also used to sign OAuth tokens |
| `PUBLIC_URL` | For OAuth | The server's public `https` address, without `/mcp` |
| `OAUTH_PASSWORD` | For OAuth | Password for the sign-in page, at least 12 characters |
| `NANO_BANANA_PRO_MODEL` | No | Gemini model behind `pro`. Default `gemini-3-pro-image` |
| `NANO_BANANA_MODEL` | No | Gemini model behind `flash`. Default `gemini-2.5-flash-image` |
| `OUTPUT_DIR` | No | Where images are saved. Default `/data/images` |
| `PORT` | No | Default `3000` |

Set `PUBLIC_URL` and `OAUTH_PASSWORD` together, or leave both out to turn OAuth off. The server won't start if a setting is missing or invalid, and the log says which one.

## Connect Claude

### claude.ai and the Claude apps

This needs OAuth turned on and a public `https` address.

1. Open [your connectors](https://claude.ai/customize/connectors) and add a custom connector.
2. Enter `https://YOUR-DOMAIN/mcp` and choose OAuth as the sign-in method.
3. Connect it, and enter your `OAUTH_PASSWORD`.

### Claude Code

Connectors added on claude.ai also load in Claude Code when it's signed in to the same account. To add the server on one machine instead, use the token:

```bash
claude mcp add --scope user --transport http nano-banana https://YOUR-DOMAIN/mcp --header "Authorization: Bearer YOUR_TOKEN"
```

## Deploy

Any host that can build a Dockerfile will work.

1. Build from this folder. The container listens on port `3000`.
2. Add the settings above as environment variables.
3. Put it behind a reverse proxy that handles `https`. Claude's servers must be able to reach it from the internet.
4. Use `/health` for health checks.
5. Optionally, mount a volume at `/data/images` that the container's `node` user can write to. Without one, saved images are lost on each deploy.

### Hosting under a path

To serve it at an address like `https://mcp.example.com/nano-banana`, set `PUBLIC_URL` to that address and have your proxy send both of these to the container:

```
https://mcp.example.com/nano-banana
https://mcp.example.com/.well-known/oauth-authorization-server/nano-banana
```

The second one is needed because OAuth clients look for sign-in details at the root of the domain. It works whether or not the proxy strips the path prefix.

## Security

- Everything except `/health` and the OAuth endpoints needs a valid token.
- Only Claude can complete a sign-in: the callback must be claude.ai, or Claude Code on your own computer.
- Wrong passwords are limited to 10 per 15 minutes for each IP address.
- Access tokens last an hour. Refresh tokens last 90 days and work once.
- To sign everyone out, change `OAUTH_PASSWORD` or `MCP_AUTH_TOKEN` and redeploy.

It's built for one owner. Everyone who signs in shares the same password and the same Gemini key.

## Limits

- Run a single instance when OAuth is on. Used codes and refresh tokens are tracked in memory.
- Saved images are never deleted.
- Google retires model names from time to time. If images fail with a "not found" error, set `NANO_BANANA_PRO_MODEL` or `NANO_BANANA_MODEL` to a current one.

## Development

```bash
npm ci
```

```bash
npm test
```

The tests use a fake image generator, so they need no API key and cost nothing.
