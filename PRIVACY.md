# Privacy

Chat Bridge Exporter reads visible chat text and detected attachment references from the active browser tab only after you click the extension button.

The extension does not:

- Send chat content to a server.
- Use analytics.
- Track browsing history.
- Connect to AI platform accounts.
- Read hidden server-side chat history.

When ZIP export is enabled, the extension attempts to fetch detected attachment URLs with the browser session that is already active on the page. If a visible image cannot be fetched directly, the extension may save the visible on-page preview into the ZIP. Saved files are created locally through Chrome's downloads API.
