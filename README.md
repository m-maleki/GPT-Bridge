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

## Install

Pre-built files are attached to each [release](https://github.com/m-maleki/GPT-Bridge/releases) (when one exists). Otherwise build it yourself (it takes a minute).
You need [Node.js](https://nodejs.org) 22 or newer and Git.

### Windows

```powershell
git clone https://github.com/m-maleki/GPT-Bridge.git GPT-Bridge
cd GPT-Bridge
npm install
npm run dist:win      # portable .exe in .\release
```

Double-click the `.exe`. If SmartScreen warns, choose **More info → Run anyway**.
On first start Windows Firewall may ask about network access: allow it (needed
only for LAN sharing).

### macOS

```bash
git clone https://github.com/m-maleki/GPT-Bridge.git GPT-Bridge && cd GPT-Bridge
npm install
npm run dist:mac      # .dmg and .zip in ./release (must be built on a Mac)
```

The app is not signed. The first time, right-click the app → **Open** → **Open**,
or run `xattr -cr "/Applications/GPT Bridge.app"`.

### Linux

```bash
git clone https://github.com/m-maleki/GPT-Bridge.git GPT-Bridge && cd GPT-Bridge
npm install
npm run dist:linux    # AppImage and .deb in ./release
chmod +x release/*.AppImage && ./release/*.AppImage
# or: sudo apt install ./release/*.deb
```

If the AppImage does not start, install FUSE (`sudo apt install libfuse2`).

### Run from source (any OS)

```bash
npm install
npm run dev
```

## Use it

1. Click **Sign in with ChatGPT** and finish in the browser. Port `1455` must be free during sign-in.
2. Click **Start**.
3. In your tool set Base URL and API key to the values shown in the app:

```bash
curl http://127.0.0.1:8317/v1/chat/completions \
  -H "Authorization: Bearer <your key>" \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt-6-luna","messages":[{"role":"user","content":"Hello"}]}'
```

### Cursor / SDKs

- **OpenAI SDK (Python):** `OpenAI(base_url="http://127.0.0.1:8317/v1", api_key="<your key>")`
- **OpenAI SDK (JS):** `new OpenAI({ baseURL: "http://127.0.0.1:8317/v1", apiKey: "<your key>" })`
- **Cursor / other apps:** set the OpenAI base URL override and the API key to the same values.

### Share on your network

Turn on **Share on local network** (off by default). The app then lists your
network address, for example `http://192.168.1.20:8317/v1`. Friends use that
address with the same API key. Only enable it on networks you trust.

### Settings

Change the port in the app (1024–65535) and press **Apply**. **New key** replaces the API key.

## License

MIT
