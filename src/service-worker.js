chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "CHAT_SAVER_EXTRACT_ACTIVE_TAB") {
    return false;
  }

  extractActiveTab()
    .then((conversation) => sendResponse({ ok: true, conversation }))
    .catch((error) => sendResponse({ ok: false, error: error.message }));

  return true;
});

async function extractActiveTab() {
  const [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });

  if (!tab?.id || !tab.url) {
    throw new Error("No active tab is available.");
  }

  if (!/^https?:\/\//.test(tab.url)) {
    throw new Error("Chrome does not allow extensions to read this kind of page.");
  }

  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ["src/content-script.js"]
  });

  const conversation = await chrome.tabs.sendMessage(tab.id, {
    type: "CHAT_SAVER_EXTRACT"
  });

  if (shouldCaptureVisibleTab(conversation)) {
    try {
      conversation.visibleTabCapture = {
        dataUrl: await chrome.tabs.captureVisibleTab(tab.windowId, {
          format: "png"
        }),
        capturedAt: new Date().toISOString()
      };
    } catch (error) {
      conversation.warnings = [...(conversation.warnings || []), `Could not capture visible image previews: ${error.message}`];
    }
  }

  return conversation;
}

function shouldCaptureVisibleTab(conversation) {
  return (conversation.attachments || []).some((attachment) =>
    ["image", "visible-image"].includes(attachment.type) && attachment.visibleRect
  );
}
