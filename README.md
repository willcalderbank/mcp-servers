# mcp-servers

Small, self-hosted [MCP](https://modelcontextprotocol.io) servers that give Claude extra tools.

| Server | What it does |
|---|---|
| [nano-banana](./nano-banana) | Generates and edits images with Google's Gemini image models |

## How it's organised

Each folder is a complete server with its own Dockerfile, tests and README. Nothing is shared between them, so you can deploy one without the others.

## Run one

You need Docker, or Node 22. Using `nano-banana` as the example:

```bash
git clone https://github.com/willcalderbank/mcp-servers.git
```

```bash
cd mcp-servers/nano-banana
```

Then follow [its README](./nano-banana/README.md).

To deploy on [Coolify](https://coolify.io), create an app from this repo with the Dockerfile build pack, and set the base directory to the server's folder, for example `/nano-banana`.
