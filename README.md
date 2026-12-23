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

## Download

Ready-made files are attached to each
[release](https://github.com/m-maleki/GPT-Bridge/releases/latest):

| System | File | What it is |
| --- | --- | --- |
| Windows | `GPT-Bridge-Setup-<version>.exe` | Installer. Per-user, no admin rights needed. Adds a Start Menu entry and an uninstaller. |
| Windows | `GPT-Bridge-Portable-<version>.exe` | Single file, nothing to install. Run it from anywhere, delete it to remove it. |
| macOS | `GPT Bridge-<version>.dmg` (or `.zip`) | Unsigned app. See the macOS notes below. |
| Linux | `GPT-Bridge-<version>.AppImage` or `.deb` | AppImage runs anywhere. The `.deb` is for Debian/Ubuntu. |

If there is no release yet, build it yourself with the steps below.

### Windows

**Installer:** double-click `GPT-Bridge-Setup-<version>.exe`. It installs for
your user only and starts the app when it finishes.

**Portable:** double-click `GPT-Bridge-Portable-<version>.exe`. Your settings
and sign-in are stored in your user profile, not next to the file, so you can
move or update the file freely.

The files are not code-signed, so SmartScreen warns the first time: choose
**More info → Run anyway**. On first start, Windows Firewall may ask about
network access: allow it (needed only for LAN sharing).

### macOS

Open the `.dmg` and drag **GPT Bridge** to Applications. The app is not signed.
The first time, right-click the app → **Open** → **Open**, or run:

```bash
xattr -cr "/Applications/GPT Bridge.app"
```

### Linux

```bash
chmod +x GPT-Bridge-*.AppImage && ./GPT-Bridge-*.AppImage
# or on Debian/Ubuntu:
sudo apt install ./GPT-Bridge-*.deb
```

If the AppImage does not start, install FUSE (`sudo apt install libfuse2`).

## Build from source

You need [Node.js](https://nodejs.org) 22 or newer and Git.

```bash
git clone https://github.com/m-maleki/GPT-Bridge.git
cd GPT-Bridge
npm install
```

**Run it without packaging (any OS):**

```bash
npm run dev
```

**Build the installable files** into `release/`. Each OS can only build its own
format, so run the command on that OS:

| System | Command | Output |
| --- | --- | --- |
| Windows | `npm run dist:win` | installer and portable `.exe` |
| macOS | `npm run dist:mac` | `.dmg` and `.zip` |
| Linux | `npm run dist:linux` | `.AppImage` and `.deb` |

Pushing a tag such as `v0.1.0` makes GitHub Actions build all three and attach
the files to a release.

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

Change the port in the app (1024–65535) and press **Apply**. **Generate new API key** replaces the API key.

### Tray and start with system

GPT Bridge keeps running in the tray (the menu bar on macOS). Closing the
window hides it. Click the tray icon to open the window again, and use **Quit**
in the tray menu to stop the app. The tray menu can also start and stop the
server.

Turn on **Start with system** to start GPT Bridge when you sign in to your
computer. It starts hidden in the tray and starts the server with your saved
settings. Opening the app yourself shows the window. This switch works only in
the built app (installer or portable), not with `npm run dev`.

- **Windows:** adds an entry under Startup apps.
- **macOS:** adds a launch agent in `~/Library/LaunchAgents`.
- **Linux:** adds `gpt-bridge.desktop` to `~/.config/autostart`. On GNOME, the
  tray icon needs the AppIndicator extension.

If you move the app file, turn the switch off and on again.

## License

MIT
