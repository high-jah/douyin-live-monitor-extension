const EVENTS_KEY = "douyinLiveEventsByRoom";
const SNAPSHOTS_KEY = "douyinLiveSnapshotsByRoom";
const SNAPSHOT_KEY = "douyinLiveSnapshot";
const RECORDING_KEY = "douyinLiveRecording";
const MAX_EVENTS = 5000;
const MAX_SNAPSHOTS = 2000;
const OFFSCREEN_URL = "offscreen.html";

chrome.runtime.onInstalled.addListener(syncSidePanelBehavior);
chrome.runtime.onStartup.addListener(syncSidePanelBehavior);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message?.type) return false;

  if (message.type === "LIVE_EVENT_BATCH") {
    saveEventBatch(message.payload, sender.tab)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === "LIVE_SNAPSHOT") {
    saveSnapshot(message.payload, sender.tab)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === "START_RECORDING") {
    startRecording()
      .then((recording) => sendResponse({ ok: true, recording }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === "STOP_RECORDING") {
    chrome.runtime.sendMessage({ type: "OFFSCREEN_STOP_RECORDING" }, (response) => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      sendResponse(response || { ok: true });
    });
    return true;
  }

  if (message.type === "OFFSCREEN_RECORDING_STARTED") {
    setRecording(message.payload)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === "OFFSCREEN_RECORDING_STOPPED") {
    clearRecording()
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === "SAVE_RECORDING") {
    saveRecording(message.payload)
      .then((downloadId) => sendResponse({ ok: true, downloadId }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === "CLEAR_EVENTS") {
    chrome.storage.local
      .set({ [EVENTS_KEY]: {}, [SNAPSHOTS_KEY]: {}, [SNAPSHOT_KEY]: null })
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  return false;
});

async function syncSidePanelBehavior() {
  if (!chrome.sidePanel?.setPanelBehavior) return;
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
}

async function startRecording() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !isDouyinUrl(tab.url)) {
    throw new Error("请先切到正在播放的抖音直播标签页。");
  }

  await ensureOffscreenDocument();
  const recording = {
    tabId: tab.id,
    url: tab.url,
    title: tab.title || "douyin-live",
    startedAt: new Date().toISOString()
  };
  const capture = await getCaptureStream(tab);

  const response = await chrome.runtime.sendMessage({
    type: "OFFSCREEN_START_RECORDING",
    payload: { ...capture, recording }
  });

  if (!response?.ok) {
    throw new Error(response?.error || "录制启动失败。");
  }

  await setRecording(recording);
  return recording;
}

async function getCaptureStream(tab) {
  try {
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    return { streamId, source: "tab" };
  } catch (error) {
    const message = String(error?.message || error);
    if (!message.includes("activeTab") && !message.includes("not been invoked")) throw error;
    const streamId = await chooseDesktopStream(tab);
    return { streamId, source: "desktop" };
  }
}

function chooseDesktopStream(tab) {
  return new Promise((resolve, reject) => {
    const requestId = chrome.desktopCapture.chooseDesktopMedia(["tab", "audio"], tab, (streamId) => {
      if (!streamId) {
        reject(new Error("未选择要录制的标签页。"));
        return;
      }
      resolve(streamId);
    });

    if (!requestId) reject(new Error("无法打开标签页录制选择器。"));
  });
}

async function ensureOffscreenDocument() {
  const existing = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)]
  });

  if (existing.length) return;

  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ["USER_MEDIA"],
    justification: "Record the active Douyin live tab with MediaRecorder."
  });
}

async function saveEventBatch(payload, tab) {
  const events = Array.isArray(payload?.events) ? payload.events : [];
  if (!events.length) return;

  const result = await chrome.storage.local.get(EVENTS_KEY);
  const eventsByRoom = isPlainObject(result[EVENTS_KEY]) ? result[EVENTS_KEY] : {};
  const normalized = events.map((event) => normalizeEvent(event, tab, payload?.roomId));

  for (const event of normalized) {
    const roomId = event.roomId || "unknown";
    const current = Array.isArray(eventsByRoom[roomId]) ? eventsByRoom[roomId] : [];
    const duplicate = current.some((item) => item.type === event.type && item.rawText === event.rawText);
    if (!duplicate) {
      eventsByRoom[roomId] = [event, ...current].slice(0, MAX_EVENTS);
    }
  }

  await chrome.storage.local.set({ [EVENTS_KEY]: eventsByRoom });
}

async function saveSnapshot(payload, tab) {
  const roomId = clean(payload?.roomId) || getRoomIdFromUrl(tab?.url || payload?.roomUrl || "") || "unknown";
  const capturedAt = new Date().toISOString();
  const snapshot = {
    ...(payload || {}),
    roomId,
    tabId: tab?.id || null,
    url: tab?.url || "",
    capturedAt
  };

  const result = await chrome.storage.local.get(SNAPSHOTS_KEY);
  const snapshotsByRoom = isPlainObject(result[SNAPSHOTS_KEY]) ? result[SNAPSHOTS_KEY] : {};
  const current = Array.isArray(snapshotsByRoom[roomId]) ? snapshotsByRoom[roomId] : [];
  snapshotsByRoom[roomId] = [snapshot, ...current].slice(0, MAX_SNAPSHOTS);

  await chrome.storage.local.set({
    [SNAPSHOT_KEY]: snapshot,
    [SNAPSHOTS_KEY]: snapshotsByRoom
  });
}

async function setRecording(recording) {
  await chrome.storage.local.set({
    [RECORDING_KEY]: {
      ...(recording || {}),
      isRecording: true
    }
  });
}

async function clearRecording() {
  await chrome.storage.local.set({ [RECORDING_KEY]: null });
}

async function saveRecording(payload) {
  if (!payload?.dataUrl) throw new Error("没有收到录制数据。");

  const filename = safeFilename(payload.filename || `douyin-live-${Date.now()}.webm`);
  return chrome.downloads.download({
    url: payload.dataUrl,
    filename: `douyin-live-recordings/${filename}`,
    saveAs: true
  });
}

function normalizeEvent(event, tab, fallbackRoomId) {
  const roomId = clean(event.roomId || fallbackRoomId) || getRoomIdFromUrl(tab?.url || event.url || "") || "unknown";
  return {
    id: event.id || `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    roomId,
    roomTitle: clean(event.roomTitle),
    author: clean(event.author),
    type: event.type || "message",
    text: clean(event.text),
    user: clean(event.user),
    amount: clean(event.amount),
    giftName: clean(event.giftName),
    giftCount: clean(event.giftCount),
    giftValue: clean(event.giftValue),
    rawText: clean(event.rawText || event.text),
    url: tab?.url || event.url || "",
    tabId: tab?.id || null,
    capturedAt: event.capturedAt || new Date().toISOString()
  };
}

function getRoomIdFromUrl(url = "") {
  try {
    const parsed = new URL(url);
    const pathRoomId = parsed.pathname.match(/\/(?:webcast\/)?(\d{5,})/);
    if (pathRoomId) return pathRoomId[1];

    for (const key of ["room_id", "roomId", "web_rid", "rid"]) {
      const value = parsed.searchParams.get(key);
      if (value) return value;
    }

    const pathId = parsed.pathname.split("/").filter(Boolean).pop();
    if (pathId) return pathId;
  } catch {
    return "";
  }
  return "";
}

function isPlainObject(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

function isDouyinUrl(url = "") {
  try {
    return new URL(url).hostname.endsWith("douyin.com");
  } catch {
    return false;
  }
}

function safeFilename(name) {
  return String(name)
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

function clean(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}
