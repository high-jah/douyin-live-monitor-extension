let recorder = null;
let chunks = [];
let currentRecording = null;
let stream = null;

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "OFFSCREEN_START_RECORDING") {
    start(message.payload)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "OFFSCREEN_STOP_RECORDING") {
    stop()
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  return false;
});

async function start(payload) {
  if (recorder?.state === "recording") {
    throw new Error("当前已经在录制。");
  }

  currentRecording = payload.recording;
  chunks = [];

  const source = payload.source === "desktop" ? "desktop" : "tab";
  stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: source,
        chromeMediaSourceId: payload.streamId
      }
    },
    video: {
      mandatory: {
        chromeMediaSource: source,
        chromeMediaSourceId: payload.streamId
      }
    }
  });

  const mimeType = chooseMimeType();
  recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  recorder.ondataavailable = (event) => {
    if (event.data?.size) chunks.push(event.data);
  };
  recorder.onstop = handleStop;
  recorder.start(1000);

  await chrome.runtime.sendMessage({
    type: "OFFSCREEN_RECORDING_STARTED",
    payload: currentRecording
  });
}

async function stop() {
  if (!recorder || recorder.state === "inactive") {
    throw new Error("当前没有正在进行的录制。");
  }
  recorder.stop();
}

async function handleStop() {
  const blob = new Blob(chunks, { type: recorder.mimeType || "video/webm" });
  const dataUrl = await blobToDataUrl(blob);
  const filename = buildFilename(currentRecording);

  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  recorder = null;
  chunks = [];

  await chrome.runtime.sendMessage({
    type: "SAVE_RECORDING",
    payload: { dataUrl, filename }
  });
  await chrome.runtime.sendMessage({ type: "OFFSCREEN_RECORDING_STOPPED" });
}

function chooseMimeType() {
  const candidates = [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm"
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

function buildFilename(recording) {
  const title = String(recording?.title || "douyin-live").replace(/[\\/:*?"<>|]+/g, "-");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `${title}-${stamp}.webm`;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error("录制文件读取失败。"));
    reader.readAsDataURL(blob);
  });
}
