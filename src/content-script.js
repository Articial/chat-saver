(() => {
  if (globalThis.__chatBridgeExporterInstalled) {
    return;
  }

  globalThis.__chatBridgeExporterInstalled = true;

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "CHAT_SAVER_EXTRACT") {
      return false;
    }

    try {
      sendResponse(extractConversation());
    } catch (error) {
      sendResponse({
        provider: providerName(),
        title: document.title || "Untitled chat",
        url: location.href,
        capturedAt: new Date().toISOString(),
        turns: [],
        warnings: [error.message]
      });
    }

    return true;
  });

  function extractConversation() {
    const candidates = [
      roleAttributeCandidates(),
      selectorCandidates(providerSelectors()),
      selectorCandidates(commonSelectors()),
      articleCandidates(),
      mainBlockCandidates()
    ];

    const selected = candidates
      .map(scoreCandidateSet)
      .filter((result) => result.turns.length)
      .sort((a, b) => b.score - a.score)[0];

    const turns = selected ? selected.turns : [];
    const withRoles = assignMissingRoles(turns);
    const indexedTurns = withRoles.map((turn, index) => ({
      ...turn,
      index: index + 1
    }));

    return {
      provider: providerName(),
      title: document.title || "Untitled chat",
      url: location.href,
      capturedAt: new Date().toISOString(),
      turns: indexedTurns.map((turn) => ({
        index: turn.index,
        role: turn.role,
        text: turn.text
      })),
      attachments: extractAttachments(indexedTurns),
      warnings: selected?.warnings || []
    };
  }

  function extractAttachments(turns) {
    const candidates = [
      ...linkAttachmentCandidates(turns),
      ...attachmentContainerCandidates(turns),
      ...attachmentImageCandidates(turns),
      ...chatImageCandidates(turns)
    ];
    const unique = [];
    const seen = new Set();

    for (const candidate of candidates) {
      const normalized = normalizeAttachment(candidate);
      if (!normalized) {
        continue;
      }

      const key = `${normalized.url || "no-url"}::${normalized.name.toLowerCase()}`;
      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
      unique.push({
        index: unique.length + 1,
        ...normalized
      });
    }

    return unique;
  }

  function linkAttachmentCandidates(turns) {
    return Array.from(document.querySelectorAll("a[href], a[download]"))
      .filter(isVisible)
      .map((link) => {
        const href = link.getAttribute("href") || "";
        const url = href ? new URL(href, location.href).href : "";
        const name = attachmentName(link, url);

        return {
          element: link,
          name,
          url,
          type: "link",
          mimeType: "",
          turnIndex: findTurnIndex(link, turns),
          source: "link"
        };
      })
      .filter((candidate) => isLikelyAttachment(candidate.element, candidate.name, candidate.url));
  }

  function attachmentContainerCandidates(turns) {
    const selectors = [
      "[data-testid*='attachment' i]",
      "[data-testid*='file' i]",
      "[data-testid*='document' i]",
      "[aria-label*='attachment' i]",
      "[aria-label*='file' i]",
      "[aria-label*='document' i]",
      "[class*='attachment' i]",
      "[class*='file' i]",
      "[class*='document' i]"
    ];
    const elements = uniqueElements(
      selectors.flatMap((selector) => {
        try {
          return Array.from(document.querySelectorAll(selector));
        } catch (_error) {
          return [];
        }
      })
    );

    return elements.filter(isVisible).map((element) => {
      const link = element.matches("a[href]") ? element : element.querySelector("a[href], a[download]");
      const url = link?.getAttribute("href") ? new URL(link.getAttribute("href"), location.href).href : "";

      return {
        element,
        name: attachmentName(link || element, url),
        url,
        type: url ? "container-link" : "metadata-only",
        mimeType: "",
        turnIndex: findTurnIndex(element, turns),
        source: "attachment-container"
      };
    });
  }

  function attachmentImageCandidates(turns) {
    const images = Array.from(document.querySelectorAll("img[src]")).filter((image) => {
      const src = image.getAttribute("src") || "";
      const parentLooksLikeAttachment = Boolean(
        image.closest(
          "[data-testid*='attachment' i], [data-testid*='file' i], [class*='attachment' i], [class*='file' i]"
        )
      );

      return isVisible(image) && parentLooksLikeAttachment && /^(blob:|data:image\/|https?:)/.test(src);
    });

    return images.filter(isLikelyChatImage).map((image) => ({
      element: image,
      name: image.getAttribute("alt") || image.getAttribute("title") || "image-attachment",
      url: new URL(image.getAttribute("src"), location.href).href,
      type: "image",
      visibleRect: visibleRect(image),
      snapshotDataUrl: imageSnapshotDataUrl(image),
      mimeType: image.getAttribute("src")?.startsWith("data:image/")
        ? image.getAttribute("src").slice(5, image.getAttribute("src").indexOf(";"))
        : "",
      turnIndex: findTurnIndex(image, turns),
      source: "attachment-image"
    }));
  }

  function chatImageCandidates(turns) {
    const turnImages = uniqueElements(
      turns.flatMap((turn) => Array.from(turn.element.querySelectorAll("img[src], picture img[src]")))
    );
    const mainImages = uniqueElements(
      Array.from(document.querySelectorAll("main img[src], [role='main'] img[src], article img[src]"))
    );
    const images = uniqueElements([...turnImages, ...mainImages]).filter(isLikelyChatImage);

    return images.map((image, index) => {
      const src = image.getAttribute("src") || "";
      const snapshotDataUrl = imageSnapshotDataUrl(image);

      return {
        element: image,
        name:
          image.getAttribute("alt") ||
          image.getAttribute("title") ||
          filenameFromUrl(src) ||
          `visible-chat-image-${index + 1}.png`,
        url: /^(blob:|data:image\/|https?:)/.test(src) ? new URL(src, location.href).href : "",
        type: "visible-image",
        visibleRect: visibleRect(image),
        snapshotDataUrl,
        mimeType: snapshotDataUrl ? "image/png" : imageMimeTypeFromUrl(src),
        turnIndex: findTurnIndex(image, turns),
        source: "visible-chat-image"
      };
    });
  }

  function normalizeAttachment(candidate) {
    const name = cleanAttachmentName(candidate.name || "");
    const url = candidate.url || "";

    if (!name && !url) {
      return null;
    }

    if (!url && !looksLikeFileName(name)) {
      return null;
    }

    return {
      name: name || filenameFromUrl(url) || "attachment",
      url,
      type: candidate.type,
      mimeType: candidate.mimeType || "",
      snapshotDataUrl: candidate.snapshotDataUrl || "",
      visibleRect: candidate.visibleRect || null,
      turnIndex: candidate.turnIndex || null,
      source: candidate.source
    };
  }

  function isLikelyAttachment(element, name, url) {
    const attrs = [
      element.getAttribute("download"),
      element.getAttribute("type"),
      element.getAttribute("aria-label"),
      element.getAttribute("title"),
      element.getAttribute("data-testid"),
      element.className
    ]
      .join(" ")
      .toLowerCase();

    if (element.hasAttribute("download")) {
      return true;
    }

    if (/^(blob:|data:)/.test(url)) {
      return true;
    }

    if (looksLikeFileName(name) || looksLikeFileName(filenameFromUrl(url))) {
      return true;
    }

    return /\b(attachment|uploaded|download|document|pdf|docx?|xlsx?|pptx?|csv|txt|file)\b/.test(attrs);
  }

  function attachmentName(element, url) {
    if (!element) {
      return filenameFromUrl(url);
    }

    return (
      element.getAttribute("download") ||
      element.getAttribute("title") ||
      element.getAttribute("aria-label") ||
      cleanText(element) ||
      filenameFromUrl(url)
    );
  }

  function cleanAttachmentName(name) {
    const cleaned = String(name)
      .replace(/\b(download|open|preview|attachment|uploaded file)\b:?/gi, "")
      .replace(/\s+/g, " ")
      .trim();

    return cleaned.slice(0, 160);
  }

  function filenameFromUrl(url) {
    if (!url) {
      return "";
    }

    if (url.startsWith("data:")) {
      return "";
    }

    try {
      const parsed = new URL(url, location.href);
      const segment = parsed.pathname.split("/").filter(Boolean).at(-1) || "";

      return decodeURIComponent(segment);
    } catch (_error) {
      return "";
    }
  }

  function looksLikeFileName(value) {
    return /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|csv|tsv|txt|md|rtf|json|jsonl|xml|zip|png|jpe?g|gif|webp|heic|svg)$/i.test(
      String(value || "").split("?")[0]
    );
  }

  function isLikelyChatImage(image) {
    if (!isVisible(image)) {
      return false;
    }

    const src = image.getAttribute("src") || "";
    if (!/^(blob:|data:image\/|https?:)/.test(src)) {
      return false;
    }

    if (isKnownUiImageUrl(src) || isInsideChromeUi(image)) {
      return false;
    }

    const rect = image.getBoundingClientRect();
    const naturalWidth = image.naturalWidth || 0;
    const naturalHeight = image.naturalHeight || 0;
    const visibleArea = rect.width * rect.height;
    const naturalArea = naturalWidth * naturalHeight;
    const label = [
      image.getAttribute("alt"),
      image.getAttribute("title"),
      image.getAttribute("aria-label"),
      image.className,
      image.id,
      filenameFromUrl(src)
    ]
      .join(" ")
      .toLowerCase();

    if (rect.width < 56 || rect.height < 56 || visibleArea < 4096) {
      return false;
    }

    if (naturalWidth && naturalHeight && naturalArea < 4096) {
      return false;
    }

    if (/\b(avatar|profile|logo|icon|sprite|emoji)\b/.test(label)) {
      return false;
    }

    return true;
  }

  function isKnownUiImageUrl(src) {
    try {
      const url = new URL(src, location.href);
      const value = `${url.hostname}${url.pathname}`.toLowerCase();

      return (
        value.includes("auth0.com/avatars/") ||
        value.includes("/avatar") ||
        value.includes("/avatars/") ||
        value.includes("/profile") ||
        value.includes("/userpic") ||
        value.includes("/logo") ||
        value.includes("/favicon")
      );
    } catch (_error) {
      return false;
    }
  }

  function isInsideChromeUi(element) {
    return Boolean(
      element.closest(
        "nav, aside, header, footer, [role='navigation'], [role='banner'], [role='toolbar'], [data-testid*='sidebar' i], [class*='sidebar' i]"
      )
    );
  }

  function imageSnapshotDataUrl(image) {
    if (!image.complete || !(image.naturalWidth || image.width) || !(image.naturalHeight || image.height)) {
      return "";
    }

    try {
      const maxDimension = 1800;
      const sourceWidth = image.naturalWidth || image.width;
      const sourceHeight = image.naturalHeight || image.height;
      const scale = Math.min(1, maxDimension / Math.max(sourceWidth, sourceHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(sourceWidth * scale));
      canvas.height = Math.max(1, Math.round(sourceHeight * scale));

      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0, canvas.width, canvas.height);

      return canvas.toDataURL("image/png");
    } catch (_error) {
      return "";
    }
  }

  function visibleRect(element) {
    const rect = element.getBoundingClientRect();
    const x = Math.max(0, rect.left);
    const y = Math.max(0, rect.top);
    const right = Math.min(window.innerWidth, rect.right);
    const bottom = Math.min(window.innerHeight, rect.bottom);

    return {
      x,
      y,
      width: Math.max(0, right - x),
      height: Math.max(0, bottom - y),
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio || 1
    };
  }

  function imageMimeTypeFromUrl(url) {
    const extension = String(url || "")
      .split("?")[0]
      .match(/\.(png|jpe?g|gif|webp|svg)$/i)?.[1]
      ?.toLowerCase();

    if (!extension) {
      return "";
    }

    if (extension === "jpg") {
      return "image/jpeg";
    }

    if (extension === "svg") {
      return "image/svg+xml";
    }

    return `image/${extension}`;
  }

  function findTurnIndex(element, turns) {
    const turn = turns.find((candidate) => candidate.element.contains(element));
    return turn?.index || null;
  }

  function providerName() {
    const host = location.hostname.replace(/^www\./, "");
    const providers = [
      ["chatgpt.com", "ChatGPT"],
      ["chat.openai.com", "ChatGPT"],
      ["claude.ai", "Claude"],
      ["gemini.google.com", "Gemini"],
      ["perplexity.ai", "Perplexity"],
      ["copilot.microsoft.com", "Microsoft Copilot"],
      ["poe.com", "Poe"],
      ["you.com", "You.com"]
    ];

    return providers.find(([domain]) => host.endsWith(domain))?.[1] || host;
  }

  function providerSelectors() {
    const host = location.hostname;

    if (host.includes("chatgpt.com") || host.includes("chat.openai.com")) {
      return [
        "[data-message-author-role]",
        "article[data-testid^='conversation-turn']",
        "[data-testid^='conversation-turn']"
      ];
    }

    if (host.includes("claude.ai")) {
      return [
        "[data-testid='user-message']",
        "[data-testid='assistant-message']",
        "[data-testid*='message']",
        ".font-claude-message",
        "[class*='font-claude-message']"
      ];
    }

    if (host.includes("gemini.google.com")) {
      return [
        "user-query",
        "model-response",
        ".query-text",
        ".response-container",
        "[class*='conversation-turn']"
      ];
    }

    if (host.includes("perplexity.ai")) {
      return [
        "[data-testid*='thread']",
        "[data-testid*='answer']",
        "[data-testid*='query']",
        "article"
      ];
    }

    if (host.includes("copilot.microsoft.com")) {
      return [
        "[data-content='user-message']",
        "[data-content='ai-message']",
        "[class*='message']"
      ];
    }

    return [];
  }

  function commonSelectors() {
    return [
      "[data-message-author-role]",
      "[data-testid*='conversation-turn' i]",
      "[data-testid*='chat-message' i]",
      "[data-testid*='assistant-message' i]",
      "[data-testid*='user-message' i]",
      "[data-testid*='message' i]",
      "[aria-label*='message' i]",
      "[class*='chat-message' i]",
      "[class*='conversation-turn' i]",
      "[class~='message']",
      "[role='article']"
    ];
  }

  function roleAttributeCandidates() {
    return Array.from(document.querySelectorAll("[data-message-author-role]"))
      .map((element) => toTurn(element, element.getAttribute("data-message-author-role")))
      .filter(Boolean);
  }

  function selectorCandidates(selectors) {
    if (!selectors.length) {
      return [];
    }

    const elements = uniqueElements(
      selectors.flatMap((selector) => {
        try {
          return Array.from(document.querySelectorAll(selector));
        } catch (_error) {
          return [];
        }
      })
    );

    return elements.map((element) => toTurn(element)).filter(Boolean);
  }

  function articleCandidates() {
    return Array.from(document.querySelectorAll("main article, article"))
      .map((element) => toTurn(element))
      .filter(Boolean);
  }

  function mainBlockCandidates() {
    const roots = Array.from(document.querySelectorAll("main, [role='main']"));
    const scope = roots.length ? roots : [document.body];
    const elements = uniqueElements(
      scope.flatMap((root) =>
        Array.from(
          root.querySelectorAll(
            "article, section, [class*='message' i], [class*='response' i], [class*='prompt' i]"
          )
        )
      )
    );

    return elements.map((element) => toTurn(element)).filter(Boolean);
  }

  function toTurn(element, roleOverride) {
    if (!isVisible(element)) {
      return null;
    }

    const text = cleanText(element);
    if (!isLikelyMessage(text, element)) {
      return null;
    }

    return {
      element,
      role: normalizeRole(roleOverride || inferRole(element)),
      text
    };
  }

  function scoreCandidateSet(turns) {
    const compact = removeNestedAndDuplicateTurns(turns);
    const totalChars = compact.reduce((sum, turn) => sum + turn.text.length, 0);
    const roleCount = compact.filter((turn) => turn.role !== "unknown").length;
    const veryLargePenalty = compact.some((turn) => turn.text.length > 12000) ? 250 : 0;
    const singleBlobPenalty = compact.length === 1 && totalChars > 4000 ? 900 : 0;
    const warnings = [];

    if (singleBlobPenalty) {
      warnings.push("The page exposed the chat as one large text block.");
    }

    return {
      turns: compact,
      score: compact.length * 90 + roleCount * 120 + Math.min(totalChars, 6000) - veryLargePenalty - singleBlobPenalty,
      warnings
    };
  }

  function removeNestedAndDuplicateTurns(turns) {
    const sorted = turns
      .slice()
      .sort((a, b) => documentPosition(a.element, b.element));

    const result = [];
    const seen = new Set();

    for (const turn of sorted) {
      const fingerprint = normalizeForDeduplication(turn.text);
      if (seen.has(fingerprint)) {
        continue;
      }

      const containsExisting = result.some((existing) => turn.element.contains(existing.element));
      const containedByExisting = result.some((existing) => existing.element.contains(turn.element));

      if (containsExisting && turn.role === "unknown") {
        continue;
      }

      if (containedByExisting) {
        const index = result.findIndex((existing) => existing.element.contains(turn.element));
        if (turn.role !== "unknown" && result[index].role === "unknown") {
          result[index] = turn;
          seen.add(fingerprint);
        }
        continue;
      }

      seen.add(fingerprint);
      result.push(turn);
    }

    return result;
  }

  function assignMissingRoles(turns) {
    return turns.map((turn, index) => {
      if (turn.role !== "unknown") {
        return turn;
      }

      return {
        ...turn,
        role: index % 2 === 0 ? "user" : "assistant"
      };
    });
  }

  function inferRole(element) {
    const attr = [
      element.getAttribute("aria-label"),
      element.getAttribute("data-testid"),
      element.getAttribute("data-test-id"),
      element.getAttribute("data-content"),
      element.className,
      element.id
    ]
      .join(" ")
      .toLowerCase();

    if (/\b(user|human|you|prompt|query)\b/.test(attr)) {
      return "user";
    }

    if (/\b(assistant|ai|bot|model|answer|response|claude|chatgpt|gemini|copilot)\b/.test(attr)) {
      return "assistant";
    }

    const label = nearestSpeakerLabel(element);
    if (label) {
      return label;
    }

    return "unknown";
  }

  function nearestSpeakerLabel(element) {
    const previous = [];
    let cursor = element.previousElementSibling;

    while (cursor && previous.length < 3) {
      previous.push(cursor);
      cursor = cursor.previousElementSibling;
    }

    const labelText = previous
      .map((node) => cleanText(node).toLowerCase())
      .find((text) => /^(you|user|human|assistant|ai|claude|chatgpt|gemini|copilot)\b/.test(text));

    if (!labelText) {
      return "";
    }

    return /^(you|user|human)\b/.test(labelText) ? "user" : "assistant";
  }

  function normalizeRole(role) {
    const value = String(role || "").toLowerCase();

    if (["user", "human", "you", "prompt", "query"].includes(value)) {
      return "user";
    }

    if (["assistant", "ai", "bot", "model", "answer", "response"].includes(value)) {
      return "assistant";
    }

    if (value.includes("user") || value.includes("human")) {
      return "user";
    }

    if (value.includes("assistant") || value.includes("model")) {
      return "assistant";
    }

    return "unknown";
  }

  function cleanText(root) {
    const pieces = [];
    walkText(root, pieces, { inCode: false });

    return pieces
      .join("")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }

  function walkText(node, pieces, state) {
    if (node.nodeType === Node.TEXT_NODE) {
      pieces.push(node.nodeValue || "");
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) {
      return;
    }

    const element = node;
    const tag = element.tagName.toLowerCase();

    if (shouldIgnoreElement(element, tag)) {
      return;
    }

    const isBlock = isBlockElement(tag);
    const nextState = {
      inCode: state.inCode || tag === "code" || tag === "pre"
    };

    if (tag === "br") {
      pieces.push("\n");
      return;
    }

    if (tag === "pre" && !pieces.at(-1)?.endsWith("\n")) {
      pieces.push("\n");
    }

    for (const child of element.childNodes) {
      walkText(child, pieces, nextState);
    }

    if (isBlock && !pieces.at(-1)?.endsWith("\n")) {
      pieces.push("\n");
    }
  }

  function shouldIgnoreElement(element, tag) {
    if (
      ["script", "style", "noscript", "svg", "canvas", "template", "button", "input", "select", "textarea"].includes(
        tag
      )
    ) {
      return true;
    }

    if (element.closest("[hidden], [aria-hidden='true']")) {
      return true;
    }

    const role = element.getAttribute("role");
    if (["button", "navigation", "menu", "menubar", "toolbar", "tooltip"].includes(role || "")) {
      return true;
    }

    return false;
  }

  function isBlockElement(tag) {
    return [
      "address",
      "article",
      "aside",
      "blockquote",
      "dd",
      "div",
      "dl",
      "dt",
      "figcaption",
      "figure",
      "footer",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "header",
      "li",
      "main",
      "ol",
      "p",
      "pre",
      "section",
      "table",
      "tbody",
      "td",
      "th",
      "thead",
      "tr",
      "ul"
    ].includes(tag);
  }

  function isLikelyMessage(text, element) {
    if (!text || text.length < 2) {
      return false;
    }

    const controlWords = /^(copy|edit|share|retry|regenerate|like|dislike|more|menu|send|stop|new chat)$/i;
    if (controlWords.test(text)) {
      return false;
    }

    if (text.length < 12 && inferRole(element) === "unknown") {
      return false;
    }

    const rect = element.getBoundingClientRect();
    if (rect.width < 120 && text.length > 80) {
      return false;
    }

    return true;
  }

  function isVisible(element) {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();

    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      Number(style.opacity) !== 0 &&
      rect.width > 0 &&
      rect.height > 0
    );
  }

  function uniqueElements(elements) {
    return Array.from(new Set(elements)).filter((element) => element instanceof Element);
  }

  function normalizeForDeduplication(text) {
    return text.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 500);
  }

  function documentPosition(a, b) {
    if (a === b) {
      return 0;
    }

    return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING ? 1 : -1;
  }
})();
