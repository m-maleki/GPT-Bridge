# GPT Bridge

A small desktop app that signs in to your **ChatGPT account** and exposes a
**local OpenAI-compatible API**, so tools like Cursor, SDKs and scripts can use
the models your plan already includes.

- Sign in with ChatGPT (browser OAuth, no password stored)
- Local server at `http://127.0.0.1:8317/v1` (port is configurable)
- `POST /v1/chat/completions` (streaming) and `GET /v1/models`
- Built-in test panel and a "Check all" probe that shows which models your account can use
- Optional LAN sharing, with a local API key (`sk-bridge-…`)
- Tokens are encrypted with the OS keystore (Electron `safeStorage`)

> **Disclaimer:** unofficial, not affiliated with or endorsed by OpenAI. It
> uses the same sign-in flow as the Codex CLI. Use it only with your own
> account, for personal testing, and make sure that fits OpenAI's terms. Use at
> your own risk.

## Run from source

```bash
npm install
npm run dev
```

Port `1455` must be free during sign-in (OAuth callback).

## Use it

1. Click **Sign in with ChatGPT** and finish in the browser.
2. Click **Start**.
3. In your tool set Base URL to the one shown, and the API key to the shown key:

```bash
curl http://127.0.0.1:8317/v1/chat/completions \
  -H "Authorization: Bearer <your key>" \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt-6-luna","messages":[{"role":"user","content":"Hello"}]}'
```

## Build

```bash
npm run dist   # Windows portable .exe in ./release
```

macOS/Linux packaging targets are not set up yet (PRs welcome).

## License

MIT
