# Contributing

Thanks for helping improve Chat Bridge Exporter.

## Useful changes

- Add or update provider selectors in `src/content-script.js`.
- Improve attachment detection for specific providers without adding broader permissions.
- Share a minimal HTML fixture when a platform fails to export correctly.
- Improve role detection without collecting extra permissions.
- Improve accessibility in the popup.

## Guardrails

Please keep the extension local-first:

- No analytics.
- No remote chat upload.
- No account scraping.
- No hidden background scanning.
- No bypassing platform access controls.

Run this before opening a pull request:

```sh
npm run verify
```
