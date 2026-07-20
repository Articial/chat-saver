const exportButton = document.querySelector("#exportButton");
const buttonText = document.querySelector("#buttonText");
const formatSelect = document.querySelector("#format");
const saveAsCheckbox = document.querySelector("#saveAs");
const includeFilesCheckbox = document.querySelector("#includeFiles");
const message = document.querySelector("#message");
const preview = document.querySelector("#preview");

const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;

const FORMAT_META = {
  markdown: {
    extension: "md",
    mime: "text/markdown"
  },
  json: {
    extension: "json",
    mime: "application/json"
  },
  text: {
    extension: "txt",
    mime: "text/plain"
  }
};

init();

function init() {
  chrome.storage.sync.get(
    {
      exportFormat: "markdown",
      saveAs: true,
      includeFiles: true
    },
    (settings) => {
      formatSelect.value = settings.exportFormat;
      saveAsCheckbox.checked = settings.saveAs;
      includeFilesCheckbox.checked = settings.includeFiles;
      updateButtonText(false);
    }
  );

  formatSelect.addEventListener("change", persistSettings);
  saveAsCheckbox.addEventListener("change", persistSettings);
  includeFilesCheckbox.addEventListener("change", () => {
    persistSettings();
    updateButtonText(false);
  });
  exportButton.addEventListener("click", handleExport);
}

function persistSettings() {
  chrome.storage.sync.set({
    exportFormat: formatSelect.value,
    saveAs: saveAsCheckbox.checked,
    includeFiles: includeFilesCheckbox.checked
  });
}

async function handleExport() {
  setBusy(true);
  setMessage("Reading the current page...");
  preview.hidden = true;

  try {
    const response = await chrome.runtime.sendMessage({
      type: "CHAT_SAVER_EXTRACT_ACTIVE_TAB"
    });

    if (!response?.ok) {
      throw new Error(response?.error || "Could not read this tab.");
    }

    const conversation = response.conversation;
    if (!conversation.turns.length) {
      throw new Error("No visible chat messages were found on this page.");
    }

    const format = formatSelect.value;
    const exportBundle = includeFilesCheckbox.checked
      ? await buildZipExport(conversation, format)
      : buildTranscriptExport(conversation, serializeConversation(conversation, format), format);
    const url = URL.createObjectURL(exportBundle.blob);

    await chrome.downloads.download({
      url,
      filename: exportBundle.filename,
      saveAs: saveAsCheckbox.checked,
      conflictAction: "uniquify"
    });

    setMessage(exportBundle.message);
    preview.textContent = exportBundle.preview.slice(0, 1400);
    preview.hidden = false;

    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  } catch (error) {
    setMessage(error.message, true);
  } finally {
    setBusy(false);
  }
}

function buildTranscriptExport(conversation, payload, format) {
  const meta = FORMAT_META[format];

  return {
    filename: buildFilename(conversation, meta.extension),
    blob: new Blob([payload], {
      type: `${meta.mime};charset=utf-8`
    }),
    message: `Downloaded ${conversation.turns.length} messages from ${conversation.provider}.`,
    preview: payload
  };
}

async function buildZipExport(conversation, format) {
  const meta = FORMAT_META[format];
  const attachments = Array.isArray(conversation.attachments) ? conversation.attachments : [];
  const files = [];
  const manifest = {
    source: conversation.url,
    provider: conversation.provider,
    capturedAt: conversation.capturedAt,
    detectedCount: attachments.length,
    downloadedCount: 0,
    skippedCount: 0,
    attachments: []
  };
  const usedZipPaths = new Set(files.map((file) => file.path));

  for (const attachment of attachments) {
    const entry = await resolveAttachment(attachment, conversation.visibleTabCapture, conversation.url);
    manifest.attachments.push(entry.manifestEntry);

    if (entry.file) {
      entry.file.path = uniqueZipPath(entry.file.path, usedZipPaths);
      entry.manifestEntry.filename = entry.file.path.replace(/^attachments\//, "");
      entry.manifestEntry.markdownPath = entry.file.path;
      files.push(entry.file);
      manifest.downloadedCount += 1;
    } else {
      manifest.skippedCount += 1;
    }
  }

  const exportConversation = {
    ...conversation,
    attachments: manifest.attachments
  };
  const payload = serializeConversation(exportConversation, format, {
    embedDownloadedImages: true
  });

  files.unshift({
    path: `conversation.${meta.extension}`,
    data: payload
  });

  files.push({
    path: "attachments-manifest.json",
    data: JSON.stringify(manifest, null, 2)
  });

  return {
    filename: buildFilename(conversation, "zip"),
    blob: ZipWriter.create(files),
    message: `Downloaded ZIP with ${conversation.turns.length} messages and ${manifest.downloadedCount}/${attachments.length} detected files.`,
    preview: [
      payload,
      "",
      `Detected files: ${attachments.length}`,
      `Downloaded files: ${manifest.downloadedCount}`,
      `Skipped files: ${manifest.skippedCount}`
    ].join("\n")
  };
}

async function resolveAttachment(attachment, visibleTabCapture, sourceUrl) {
  const manifestEntry = {
    name: attachment.name || "attachment",
    url: attachment.url || "",
    type: attachment.type || "unknown",
    source: attachment.source || "page",
    turnIndex: attachment.turnIndex || null,
    status: "skipped",
    reason: ""
  };

  if (!attachment.url) {
    const snapshot = await attachmentPreviewFile(attachment, visibleTabCapture);
    if (snapshot) {
      manifestEntry.status = "downloaded-preview";
      manifestEntry.reason = "No original file URL was exposed, so the visible image preview was saved.";
      manifestEntry.filename = snapshot.filename;
      manifestEntry.bytes = snapshot.buffer.byteLength;
      manifestEntry.contentType = "image/png";

      return {
        manifestEntry,
        file: {
          path: `attachments/${snapshot.filename}`,
          data: snapshot.buffer
        }
      };
    }

    manifestEntry.reason = "No readable file URL or visible image snapshot was exposed by the page.";
    return { manifestEntry };
  }

  try {
    const response = await fetchAttachment(attachment.url, sourceUrl);

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const contentLength = Number(response.headers.get("content-length") || "0");
    if (contentLength > MAX_ATTACHMENT_BYTES) {
      throw new Error(`File is larger than ${formatBytes(MAX_ATTACHMENT_BYTES)}.`);
    }

    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new Error(`File is larger than ${formatBytes(MAX_ATTACHMENT_BYTES)}.`);
    }

    const filename = safeAttachmentFilename(attachment, response);
    manifestEntry.status = "downloaded";
    manifestEntry.filename = filename;
    manifestEntry.bytes = buffer.byteLength;
    manifestEntry.contentType = response.headers.get("content-type") || attachment.mimeType || "";

    return {
      manifestEntry,
      file: {
        path: `attachments/${filename}`,
        data: buffer
      }
    };
  } catch (error) {
    const snapshot = await attachmentPreviewFile(attachment, visibleTabCapture);
    if (snapshot) {
      manifestEntry.status = "downloaded-preview";
      manifestEntry.reason = `Original file failed (${error.message}), so the visible image preview was saved.`;
      manifestEntry.filename = snapshot.filename;
      manifestEntry.bytes = snapshot.buffer.byteLength;
      manifestEntry.contentType = "image/png";

      return {
        manifestEntry,
        file: {
          path: `attachments/${snapshot.filename}`,
          data: snapshot.buffer
        }
      };
    }

    manifestEntry.reason = error.message;
    return { manifestEntry };
  }
}

async function fetchAttachment(url, sourceUrl) {
  const parsed = new URL(url);
  const sourceOrigin = sourceUrl ? new URL(sourceUrl).origin : "";
  const isSameOrigin = parsed.origin === sourceOrigin;

  return fetch(url, {
    credentials: isSameOrigin ? "include" : "omit"
  });
}

async function attachmentPreviewFile(attachment, visibleTabCapture) {
  const basename = (attachment.name || "visible-image")
    .replace(/\.[a-z0-9]{1,8}$/i, "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
  const snapshotBuffer = attachment.snapshotDataUrl?.startsWith("data:image/")
    ? dataUrlToArrayBuffer(attachment.snapshotDataUrl)
    : null;

  if (snapshotBuffer && snapshotBuffer.byteLength <= MAX_ATTACHMENT_BYTES) {
    return {
      filename: `${basename || "visible-image"}.png`,
      buffer: snapshotBuffer
    };
  }

  try {
    const croppedBuffer = await cropVisibleTabPreview(attachment.visibleRect, visibleTabCapture?.dataUrl);
    if (croppedBuffer && croppedBuffer.byteLength <= MAX_ATTACHMENT_BYTES) {
      return {
        filename: `${basename || "visible-image"}-visible-preview.png`,
        buffer: croppedBuffer
      };
    }
  } catch (_error) {
    return null;
  }

  return null;
}

async function cropVisibleTabPreview(visibleRect, captureDataUrl) {
  if (!visibleRect || !captureDataUrl?.startsWith("data:image/")) {
    return null;
  }

  if (visibleRect.width < 4 || visibleRect.height < 4 || !visibleRect.viewportWidth || !visibleRect.viewportHeight) {
    return null;
  }

  const image = await loadImage(captureDataUrl);
  const scaleX = image.naturalWidth / visibleRect.viewportWidth;
  const scaleY = image.naturalHeight / visibleRect.viewportHeight;
  const sx = clamp(Math.round(visibleRect.x * scaleX), 0, image.naturalWidth - 1);
  const sy = clamp(Math.round(visibleRect.y * scaleY), 0, image.naturalHeight - 1);
  const sw = clamp(Math.round(visibleRect.width * scaleX), 1, image.naturalWidth - sx);
  const sh = clamp(Math.round(visibleRect.height * scaleY), 1, image.naturalHeight - sy);
  const canvas = document.createElement("canvas");
  canvas.width = sw;
  canvas.height = sh;

  const context = canvas.getContext("2d");
  context.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);

  return dataUrlToArrayBuffer(canvas.toDataURL("image/png"));
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not load visible tab capture."));
    image.src = src;
  });
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function dataUrlToArrayBuffer(dataUrl) {
  const match = dataUrl.match(/^data:([^;,]+)?(;base64)?,(.*)$/);
  if (!match) {
    return null;
  }

  const isBase64 = Boolean(match[2]);
  const payload = match[3] || "";
  const binary = isBase64 ? atob(payload) : decodeURIComponent(payload);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes.buffer;
}

function safeAttachmentFilename(attachment, response) {
  const disposition = response.headers.get("content-disposition") || "";
  const dispositionName = disposition.match(/filename\*=UTF-8''([^;]+)|filename="?([^"]+)"?/i);
  const rawName = safeDecode(dispositionName?.[1] || dispositionName?.[2] || attachment.name || "attachment");
  const extension = extensionFromType(response.headers.get("content-type") || attachment.mimeType || "");
  const cleaned = rawName
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);

  if (!cleaned) {
    return `attachment${extension}`;
  }

  return /\.[a-z0-9]{1,8}$/i.test(cleaned) || !extension ? cleaned : `${cleaned}${extension}`;
}

function uniqueZipPath(path, usedPaths) {
  const normalized = path.replace(/\\/g, "/");
  if (!usedPaths.has(normalized)) {
    usedPaths.add(normalized);
    return normalized;
  }

  const slashIndex = normalized.lastIndexOf("/");
  const directory = slashIndex >= 0 ? `${normalized.slice(0, slashIndex + 1)}` : "";
  const basename = slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
  const extensionIndex = basename.lastIndexOf(".");
  const stem = extensionIndex > 0 ? basename.slice(0, extensionIndex) : basename;
  const extension = extensionIndex > 0 ? basename.slice(extensionIndex) : "";
  let counter = 2;
  let candidate = "";

  do {
    candidate = `${directory}${stem}-${counter}${extension}`;
    counter += 1;
  } while (usedPaths.has(candidate));

  usedPaths.add(candidate);
  return candidate;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch (_error) {
    return value;
  }
}

function extensionFromType(type) {
  const mime = String(type).split(";")[0].trim().toLowerCase();
  const extensions = {
    "application/pdf": ".pdf",
    "application/json": ".json",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.ms-excel": ".xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.ms-powerpoint": ".ppt",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "text/csv": ".csv",
    "text/markdown": ".md",
    "text/plain": ".txt"
  };

  return extensions[mime] || "";
}

function serializeConversation(conversation, format, options = {}) {
  if (format === "json") {
    return JSON.stringify(conversation, null, 2);
  }

  if (format === "text") {
    return [
      conversation.title,
      conversation.url,
      `Captured: ${conversation.capturedAt}`,
      "",
      ...conversation.turns.map((turn, index) => {
        const label = turn.role === "unknown" ? `Message ${index + 1}` : toTitleCase(turn.role);
        return `${label}\n${"-".repeat(label.length)}\n${turn.text}`;
      }),
      ...plainTextAttachmentSection(conversation)
    ].join("\n\n");
  }

  return [
    `# ${escapeMarkdown(conversation.title)}`,
    "",
    `- Source: ${conversation.url}`,
    `- Provider: ${conversation.provider}`,
    `- Captured: ${conversation.capturedAt}`,
    "",
    ...conversation.turns.map((turn, index) => {
      const label = turn.role === "unknown" ? `Message ${index + 1}` : toTitleCase(turn.role);
      const embeddedImages = options.embedDownloadedImages ? markdownImagesForTurn(conversation, turn.index) : [];
      return [`## ${escapeMarkdown(label)}`, "", turn.text, ...embeddedImages].filter(Boolean).join("\n\n");
    }),
    ...markdownAttachmentSection(conversation, options)
  ].join("\n");
}

function markdownImagesForTurn(conversation, turnIndex) {
  return imageAttachments(conversation)
    .filter((attachment) => attachment.turnIndex === turnIndex)
    .map((attachment) => `![${escapeMarkdown(attachment.name)}](${encodeMarkdownPath(attachment.markdownPath)})`);
}

function markdownAttachmentSection(conversation, options) {
  const downloaded = (conversation.attachments || []).filter((attachment) => attachment.status?.startsWith("downloaded"));
  if (!downloaded.length) {
    return [];
  }

  const unplacedImages = options.embedDownloadedImages
    ? imageAttachments(conversation).filter((attachment) => !attachment.turnIndex)
    : [];
  const lines = ["## Attachments", ""];

  for (const attachment of downloaded) {
    if (isMarkdownImageAttachment(attachment)) {
      if (!attachment.turnIndex || !options.embedDownloadedImages) {
        lines.push(`![${escapeMarkdown(attachment.name)}](${encodeMarkdownPath(attachment.markdownPath)})`);
      }
      continue;
    }

    lines.push(`- [${escapeMarkdown(attachment.name)}](${encodeMarkdownPath(attachment.markdownPath)})`);
  }

  if (!unplacedImages.length && lines.length === 2 && downloaded.every(isMarkdownImageAttachment)) {
    return [];
  }

  return [lines.join("\n")];
}

function plainTextAttachmentSection(conversation) {
  const attachments = conversation.attachments || [];
  if (!attachments.length) {
    return [];
  }

  return [
    [
      "Attachments",
      "-----------",
      ...attachments.map((attachment) => {
        const status = attachment.status ? ` (${attachment.status})` : "";
        const filename = attachment.filename ? ` - ${attachment.filename}` : "";
        return `${attachment.name}${status}${filename}`;
      })
    ].join("\n")
  ];
}

function imageAttachments(conversation) {
  return (conversation.attachments || []).filter(isMarkdownImageAttachment);
}

function isMarkdownImageAttachment(attachment) {
  return (
    attachment.markdownPath &&
    attachment.status?.startsWith("downloaded") &&
    /\.(png|jpe?g|gif|webp|svg)$/i.test(attachment.filename || attachment.markdownPath)
  );
}

function encodeMarkdownPath(path) {
  return String(path || "")
    .split("/")
    .map((part) => encodeURIComponent(part).replace(/[()]/g, (value) => `%${value.charCodeAt(0).toString(16)}`))
    .join("/");
}

function buildFilename(conversation, extension) {
  const host = new URL(conversation.url).hostname.replace(/^www\./, "");
  const date = new Date(conversation.capturedAt).toISOString().slice(0, 10);
  const title = conversation.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 52);

  return `chat-exports/${date}-${host}-${title || "conversation"}.${extension}`;
}

function formatBytes(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }

  return `${Math.round(bytes / 1024 / 1024)} MB`;
}

function escapeMarkdown(value) {
  return String(value).replace(/([\\`*_{}[\]()#+.!|-])/g, "\\$1");
}

function toTitleCase(value) {
  return value.slice(0, 1).toUpperCase() + value.slice(1);
}

function setBusy(isBusy) {
  exportButton.disabled = isBusy;
  updateButtonText(isBusy);
}

function updateButtonText(isBusy) {
  if (isBusy) {
    buttonText.textContent = includeFilesCheckbox.checked ? "Building ZIP..." : "Reading...";
    return;
  }

  buttonText.textContent = includeFilesCheckbox.checked ? "Download ZIP" : "Download chat";
}

function setMessage(text, isError = false) {
  message.textContent = text;
  message.classList.toggle("error", isError);
}
