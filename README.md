# GPT Bridge

A small desktop app that signs in to your **ChatGPT account** and exposes a
**local OpenAI-compatible API**, so tools like Cursor, SDKs and scripts can use
the models your plan already includes.

- Sign in with ChatGPT (browser OAuth, no password stored)
- `POST /v1/chat/completions` (streaming), `GET /v1/models`
- Images: `POST /v1/images/generations`, `POST /v1/images/edits`, and images in chat
- Built-in test panel and a **Check all** probe for the models your account can use
- Optional LAN sharing with a local API key, and optional HTTPS
- Runs in the tray, can start with the system
- Tokens are encrypted with the OS keystore (Electron `safeStorage`)

> **Disclaimer:** unofficial, not affiliated with or endorsed by OpenAI. It
> uses the same sign-in flow as the Codex CLI. Use it only with your own
> account, for personal testing, and make sure that fits OpenAI's terms. Use at
> your own risk.

## Download

Get the file for your system from the
[latest release](https://github.com/m-maleki/GPT-Bridge/releases/latest):

| System | File |
| --- | --- |
| Windows | `GPT-Bridge-Setup-<version>.exe` (installer, no admin needed) or `GPT-Bridge-Portable-<version>.exe` (single file) |
| macOS | `GPT-Bridge-<version>-mac-arm64.dmg` or `.zip` |
| Linux | `GPT-Bridge-<version>-x86_64.AppImage` or `GPT-Bridge-<version>-amd64.deb` |

The files are not code-signed:

- **Windows:** SmartScreen warns the first time. Choose **More info → Run anyway**.
- **macOS:** right-click the app → **Open** → **Open**, or run `xattr -cr "/Applications/GPT Bridge.app"`.
- **Linux:** `chmod +x GPT-Bridge-*.AppImage` (needs `libfuse2`), or `sudo apt install ./GPT-Bridge-*.deb`.

## Use it

1. Click **Sign in with ChatGPT** and finish in the browser. Port `1455` must be free during sign-in.
2. Click **Start**.
3. In your tool, set the Base URL and API key to the values shown in the app
   (default `http://127.0.0.1:8317/v1`).

```bash
curl http://127.0.0.1:8317/v1/chat/completions \
  -H "Authorization: Bearer <your key>" \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt-6-luna","messages":[{"role":"user","content":"Hello"}]}'
```

```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:8317/v1", api_key="<your key>")
```

In Cursor and similar apps, set the OpenAI base URL override and API key to the same values.

### Models

`GET /v1/models` lists the models your account offers. A request for any other
model is refused with `404` and `"code": "model_not_found"`. The bridge never
swaps in another model. If you leave out `model`, it uses the first one in the list.

### Images

```python
img = client.images.generate(model="gpt-6-luna", prompt="A red apple on a wooden table")
open("apple.png", "wb").write(base64.b64decode(img.data[0].b64_json))

edit = client.images.edit(image=open("apple.png", "rb"), prompt="Make it green")
```

- `model` is the chat model that reads your prompt and writes the instructions
  for the picture. OpenAI's image model draws it, and that model is the same
  for every chat model. Image model names such as `gpt-image-1` or `dall-e-3`
  are refused with `model_not_found` and a message that lists the chat models.
- Supported: `size`, `quality`, `background`, `output_format`,
  `output_compression`, `moderation`, `n` (1–10) and
  `"response_format": "url"` (returns a `data:` URL). An unknown `quality` or a
  `size` that is not `WxH` is refused with `400`. Other `WxH` sizes are mapped to
  the nearest of `1024x1024`, `1536x1024` and `1024x1536`.
- The backend may still make a different size or quality than you asked for.
  The response reports what was made: `size` is read from the image itself, and
  `quality` is the backend's value. When either differs from the request, the
  response has a `warnings` array (not part of the OpenAI format).
- The response includes `usage` (image tokens) and `model_usage` (chat model tokens).
- Edits take one or more images and an optional `mask`, as a multipart form or
  as JSON with `images: [{ "image_url": "data:..." }]`.
- `"stream": true` sends `image_generation.partial_image` and `.completed`
  events. Set `partial_images` (1–3) for previews.
- One image takes 20 seconds to a minute. Set the client timeout to at least two minutes.

**In chat:** with **Images in chat** on (the default), `/v1/chat/completions`
can return an image when the user asks for one. It comes as Markdown in
`content` (`![image](data:...)`) and in `message.images` (`delta.images` when
streaming). Older images in the history are replaced with `[image]`; only the
last reply's images go back to the model, so "now make it blue" works. The image
tool is offered only when `tool_choice` is unset or `"auto"` and no JSON
response format is set. Send `"tool_choice": "none"` or turn the switch off to
never get images.

Images count against your ChatGPT plan's image limits. They are not saved in
your ChatGPT history (the bridge sends `store: false`).

### Share on your network

Turn on **Share on local network** (off by default). The app shows your network
address, for example `http://192.168.1.20:8317/v1`; others use it with the same
API key. Enable it only on networks you trust, ideally together with HTTPS.

### HTTPS

Turn on **Use HTTPS** to serve the API over TLS. The app makes a self-signed
certificate for `localhost`, this computer's name and its network addresses
(valid 397 days, key encrypted with the OS keystore). You can also choose
**Use my own certificate…** (PEM certificate and unencrypted key, for example
from [mkcert](https://github.com/FiloSottile/mkcert)).

Clients must trust the certificate. Press **Export certificate…**, then:

- **Windows:** `Import-Certificate -FilePath gpt-bridge.crt -CertStoreLocation Cert:\CurrentUser\Root`,
  or double-click the file → **Install Certificate** → **Current User** →
  **Trusted Root Certification Authorities** (not *Automatically select*).
- **macOS:** open it in Keychain Access and set **Always Trust**.
- **Linux:** copy it to `/usr/local/share/ca-certificates/` and run `sudo update-ca-certificates`.
- **Node, Python and most SDKs** ignore the system store: use
  `NODE_EXTRA_CA_CERTS=gpt-bridge.crt`, `SSL_CERT_FILE=gpt-bridge.crt`, or
  `curl --cacert gpt-bridge.crt`.

If an address is not covered (a name error such as
`ERR_CERT_COMMON_NAME_INVALID`), the app lists it. Press **Renew certificate**
and install the new file. Compare the SHA-256 fingerprint in the app with the
one your client shows. HTTPS protects the connection only; the computer running
the bridge still sees every request.

### Settings, tray and autostart

- Change the port (1024–65535) and press **Apply**. **Generate new API key** replaces the key.
- Closing the window keeps the app in the tray. Use **Quit** in the tray menu to stop it.
- **Start with system** starts the app hidden with the server running (built app
  only, not `npm run dev`). On GNOME the tray needs the AppIndicator extension.

### Updates

The app checks GitHub for a new release shortly after it starts and every six hours; **Check for updates**
(in Settings and the tray menu) checks now. When there is one, a bar shows the new version and its notes.
One click on **Update** downloads it (with progress), installs it and starts the new version:

- **Windows installer and AppImage:** through the standard Electron updater, silently.
- **Windows portable:** the new exe replaces the old one once the app has quit.
- **macOS:** the new app replaces the old one once the app has quit (the folder must be writable, as
  `/Applications` is for an admin account).
- **.deb:** the system asks for your password, then installs the package with `apt`.

A copy run with `npm run dev` cannot update itself; use `git pull`.

## Build from source

Requires Node.js 22+.

```bash
git clone https://github.com/m-maleki/GPT-Bridge.git
cd GPT-Bridge
npm install
npm run dev            # run without packaging
npm run dist:win       # or dist:mac / dist:linux, on that OS; output in release/
```

Pushing a tag such as `v0.3.0` makes GitHub Actions build all three systems and
publish a release. The release must include the `latest*.yml` and `.blockmap` files, which the
updater reads. Raise `version` in `package.json` to match the tag, or the update is not seen as new.

## License

MIT
