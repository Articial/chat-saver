# Chat Bridge Exporter

Chat Bridge Exporter is a local-first Chrome extension that downloads the AI chat currently visible in your active browser tab. It is meant for moments where you want to continue a conversation somewhere else, archive a thread, or move your context between AI platforms.

The extension does not connect to any account, call any backend, or scrape hidden server-side history. It reads the DOM that Chrome has already rendered on the page you are viewing.

## Use cases

- Hand off an ongoing AI-assisted project to a different assistant without copying individual messages.
- Keep a local, human-readable record of research or development work.
- Archive the visible conversation and available attachments together so they can be reviewed independently.

## Features

- Exports visible chat turns from ChatGPT, Claude, Gemini, Perplexity, Copilot, Poe, You.com, and generic chat UIs.
- Downloads Markdown, JSON, plain text, or a ZIP bundle.
- Optionally detects visible uploaded files and includes accessible files in the ZIP.
- Falls back to saving visible image previews when the original uploaded image URL is private or blocked.
- Uses only `activeTab`, `scripting`, `downloads`, and `storage` permissions.
- Runs entirely in the browser.
- Keeps output auditable and easy to paste into another AI platform.

## Export workflow

```mermaid
flowchart LR
    A["Visible AI chat in active tab"] --> B["Content script: message and attachment detection"]
    P["Extension popup: export settings"] --> C["Background service worker"]
    C --> B
    B --> C
    C --> P
    P --> D["Markdown / JSON / TXT"]
    P --> E["Local ZIP with accessible attachments"]
```

The key design choice is that extraction happens in the active browser tab only when requested. Formatting and packaging happen locally in the popup; there is no central chat-history service.

## Try a two-minute demo

1. Load the unpacked extension using the steps below.
2. Open a non-sensitive AI conversation with a few test messages and, optionally, a small test image.
3. Click the extension, choose Markdown and leave the ZIP option enabled.
4. Open the downloaded archive. Inspect the conversation, attachment manifest and any included assets.
5. Repeat with JSON or plain text to compare the output formats.

Only export data that you are authorized to retain. The demo should use sample content, not your personal conversation history.

**Verification:** Run `npm run verify` from the repository root with Node.js to check JavaScript syntax and parse the manifest. This is a static check, not a full integration test across supported providers.

## Install locally

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select this project folder.
5. Open an AI chat page and click the extension button.

## How it works

When you click **Download chat**, the popup asks the background service worker to inject `src/content-script.js` into the active tab. The content script looks for visible conversation turns using a mix of known provider selectors and generic message heuristics. It also detects likely attachment links, file chips, and attachment previews exposed in the rendered page.

If **Include detected files as ZIP** is enabled, the popup creates a ZIP locally with:

- `conversation.md`, `conversation.json`, or `conversation.txt`
- `attachments-manifest.json`
- `attachments/` files that Chrome can still fetch from the active page
- `attachments/` image preview PNGs when the original image cannot be fetched but is visible in the chat

For Markdown exports, downloaded image attachments are inserted with relative image links:

```md
![uploaded image](attachments/uploaded-image.png)
```

That keeps the Markdown readable and lets the images render in tools such as GitHub, Obsidian, VS Code, and many Markdown previewers as long as the ZIP contents stay together.

## Privacy

This extension is designed to be open-source and local-only.

- No analytics.
- No remote API calls.
- No account integrations.
- No background page scanning.
- No access to tabs until you click the extension on the active page.

## Limitations

- It can only export text that is currently available in the rendered page.
- It can include original uploaded files only when the page exposes a readable link, `blob:`, or `data:` URL and that URL is still accessible.
- For visible images without readable original URLs, it saves the visible preview from the page. This may be lower resolution than the uploaded file.
- Some AI platforms show only file metadata after upload. Those files are recorded in `attachments-manifest.json` but cannot be downloaded by the extension.
- Some platforms virtualize long chats, so older messages may need to be scrolled into view before export.
- AI websites change their HTML often. Provider-specific selectors are best-effort and backed by generic extraction.
- It does not bypass token limits, paywalls, authentication, deleted chats, or platform access controls.

## Project Structure

```text
manifest.json
popup/
  popup.html
  popup.css
  popup.js
  zip.js
src/
  service-worker.js
  content-script.js
```

## Contributing

Issues and pull requests are welcome. Helpful contributions include:

- Better selectors for specific AI chat platforms.
- Test pages that reproduce extraction misses.
- Safer role detection for new UI layouts.
- Accessibility and keyboard-flow improvements.

Please avoid changes that add telemetry, external sync, account scraping, or bypass behavior. The project should stay transparent and user-controlled.

## License

MIT
