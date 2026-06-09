const EVENTS_KEY = "douyinLiveEventsByRoom";
const SNAPSHOTS_KEY = "douyinLiveSnapshotsByRoom";
const SNAPSHOT_KEY = "douyinLiveSnapshot";
const RECORDING_KEY = "douyinLiveRecording";

const state = {
  eventsByRoom: {},
  snapshotsByRoom: {},
  snapshot: null,
  recording: null,
  selectedRoomId: "all",
  query: "",
  pollTimer: null
};

document.addEventListener("DOMContentLoaded", init);

async function init() {
  bindEvents();
  await loadState();
  chooseInitialRoom();
  render();
  pollActiveLivePage();
  state.pollTimer = window.setInterval(pollActiveLivePage, 5000);

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (changes[EVENTS_KEY]) state.eventsByRoom = normalizeRoomMap(changes[EVENTS_KEY].newValue);
    if (changes[SNAPSHOTS_KEY]) state.snapshotsByRoom = normalizeRoomMap(changes[SNAPSHOTS_KEY].newValue);
    if (changes[SNAPSHOT_KEY]) state.snapshot = changes[SNAPSHOT_KEY].newValue || null;
    if (changes[RECORDING_KEY]) state.recording = changes[RECORDING_KEY].newValue || null;
    keepSelectedRoomValid();
    render();
  });
}

function bindEvents() {
  document.getElementById("roomSelect").addEventListener("change", (event) => {
    state.selectedRoomId = event.target.value;
    render();
  });
  document.getElementById("searchInput").addEventListener("input", (event) => {
    state.query = event.target.value.trim().toLowerCase();
    renderEvents();
  });
  document.getElementById("startRecordBtn").addEventListener("click", startRecording);
  document.getElementById("stopRecordBtn").addEventListener("click", stopRecording);
  document.getElementById("refreshBtn").addEventListener("click", refreshContentScript);
  document.getElementById("exportJsonBtn").addEventListener("click", exportJson);
  document.getElementById("exportCsvBtn").addEventListener("click", exportCsv);
  document.getElementById("exportOnlineBtn").addEventListener("click", exportOnlineCsv);
  document.getElementById("exportGiftBtn").addEventListener("click", exportGiftCsv);
  document.getElementById("clearBtn").addEventListener("click", clearEvents);
}

async function loadState() {
  const result = await chrome.storage.local.get([EVENTS_KEY, SNAPSHOTS_KEY, SNAPSHOT_KEY, RECORDING_KEY]);
  state.eventsByRoom = normalizeRoomMap(result[EVENTS_KEY]);
  state.snapshotsByRoom = normalizeRoomMap(result[SNAPSHOTS_KEY]);
  state.snapshot = result[SNAPSHOT_KEY] || null;
  state.recording = result[RECORDING_KEY] || null;
}

function render() {
  renderRoomSelect();
  const snapshot = selectedSnapshot();
  const status = snapshot?.roomUrl ? `房间号：${snapshot.roomId || "unknown"}` : "等待连接直播页";
  document.getElementById("liveTitle").textContent = snapshot?.title || "抖音直播监控";
  document.getElementById("liveAuthor").textContent = snapshot?.author ? `主播：${snapshot.author}` : "主播未识别";
  document.getElementById("roomStatus").textContent = status;

  const badge = document.getElementById("recordBadge");
  badge.textContent = state.recording?.isRecording ? "录制中" : "未录制";
  badge.classList.toggle("recording", state.recording?.isRecording === true);

  document.getElementById("stopRecordBtn").disabled = state.recording?.isRecording !== true;
  document.getElementById("startRecordBtn").disabled = state.recording?.isRecording === true;

  renderStats();
  renderEvents();
}

function renderStats() {
  const events = selectedEvents();
  const snapshot = selectedSnapshot();
  const counts = events.reduce(
    (acc, event) => {
      acc[event.type] = (acc[event.type] || 0) + 1;
      return acc;
    },
    { comment: 0, gift: 0, system: 0, metric: 0 }
  );

  document.getElementById("stats").innerHTML = `
    <div><span>评论/弹幕</span><strong>${counts.comment || 0}</strong></div>
    <div><span>礼物/打赏</span><strong>${counts.gift || 0}</strong></div>
    <div><span>当前在线</span><strong>${escapeHtml(formatOnline(snapshot) || "未捕获")}</strong></div>
    <div><span>最新打赏</span><strong>${escapeHtml(formatLatestGift() || "未捕获")}</strong></div>
  `;
}

function renderEvents() {
  const list = document.getElementById("eventList");
  const events = filteredEvents().slice(0, 100);
  document.getElementById("matchCount").textContent = `${events.length} 条`;

  if (!events.length) {
    list.innerHTML = state.query
      ? '<div class="empty">没有匹配的直播事件。</div>'
      : '<div class="empty">打开抖音直播页后，新的可见评论和礼物会出现在这里。</div>';
    return;
  }

  list.innerHTML = events.map(renderEvent).join("");
}

function renderRoomSelect() {
  const select = document.getElementById("roomSelect");
  const roomIds = getRoomIds();
  const options = [
    `<option value="all">全部房间</option>`,
    ...roomIds.map((roomId) => `<option value="${escapeAttr(roomId)}">${escapeHtml(roomLabel(roomId))}</option>`)
  ];

  select.innerHTML = options.join("");
  select.value = roomIds.includes(state.selectedRoomId) ? state.selectedRoomId : "all";
  state.selectedRoomId = select.value;
}

function filteredEvents() {
  const events = selectedEvents();
  if (!state.query) return events;

  return events.filter((event) => {
    const haystack = [
      event.roomId,
      event.type,
      event.user,
      event.text,
      event.amount,
      event.rawText,
      event.capturedAt
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(state.query);
  });
}

function renderEvent(event) {
  const time = event.capturedAt ? new Date(event.capturedAt).toLocaleTimeString("zh-CN", { hour12: false }) : "";
  return `
    <article class="event">
      <div class="event-head">
        <span class="type">${typeLabel(event.type)}</span>
        <time>${escapeHtml(time)}</time>
      </div>
      <p>${escapeHtml(event.rawText || event.text || "")}</p>
    </article>
  `;
}

async function startRecording() {
  const response = await chrome.runtime.sendMessage({ type: "START_RECORDING" });
  if (!response?.ok) alert(response?.error || "录制启动失败。");
}

async function stopRecording() {
  const response = await chrome.runtime.sendMessage({ type: "STOP_RECORDING" });
  if (!response?.ok) alert(response?.error || "录制停止失败。");
}

async function refreshContentScript() {
  await pollActiveLivePage(true);
}

async function pollActiveLivePage(showError = false) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !isDouyinUrl(tab.url)) return;

    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: probeDouyinLivePage
    });
    const payload = result?.result;
    if (!payload) return;

    await chrome.runtime.sendMessage({ type: "LIVE_SNAPSHOT", payload: payload.snapshot });
    if (payload.events?.length) {
      await chrome.runtime.sendMessage({
        type: "LIVE_EVENT_BATCH",
        payload: {
          roomId: payload.snapshot.roomId,
          events: payload.events
        }
      });
    }
  } catch (error) {
    if (showError) alert(`刷新采集失败：${error.message}`);
  }
}

function exportJson() {
  const payload = {
    selectedRoomId: state.selectedRoomId,
    snapshot: selectedSnapshot(),
    snapshots: selectedSnapshots(),
    gifts: selectedGifts(),
    events: selectedEvents(),
    exportedAt: new Date().toISOString()
  };
  downloadText(`douyin-live-events-${dateStamp()}.json`, JSON.stringify(payload, null, 2), "application/json");
}

function exportCsv() {
  const eventRows = [
    ["roomId", "capturedAt", "type", "user", "text", "amount", "giftName", "giftCount", "giftValue", "rawText", "url"],
    ...selectedEvents().map((event) => [
      event.roomId || "",
      event.capturedAt || "",
      event.type || "",
      event.user || "",
      event.text || "",
      event.amount || "",
      event.giftName || "",
      event.giftCount || "",
      event.giftValue || "",
      event.rawText || "",
      event.url || ""
    ])
  ];
  const onlineRows = [
    [],
    ["online snapshots"],
    ["roomId", "capturedAt", "onlineValue", "onlineText", "title", "author", "url"],
    ...selectedSnapshots().map((snapshot) => [
      snapshot.roomId || "",
      snapshot.capturedAt || "",
      typeof snapshot.onlineValue === "number" ? snapshot.onlineValue : "",
      snapshot.onlineText || "",
      snapshot.title || "",
      snapshot.author || "",
      snapshot.url || snapshot.roomUrl || ""
    ])
  ];
  const csv = [...eventRows, ...onlineRows].map((row) => row.map(csvCell).join(",")).join("\n");
  downloadText(`douyin-live-events-${dateStamp()}.csv`, csv, "text/csv;charset=utf-8");
}

function exportOnlineCsv() {
  const rows = [
    ["roomId", "capturedAt", "onlineValue", "onlineText", "title", "author", "url"],
    ...selectedSnapshots().map((snapshot) => [
      snapshot.roomId || "",
      snapshot.capturedAt || "",
      typeof snapshot.onlineValue === "number" ? snapshot.onlineValue : "",
      snapshot.onlineText || "",
      snapshot.title || "",
      snapshot.author || "",
      snapshot.url || snapshot.roomUrl || ""
    ])
  ];
  const csv = rows.map((row) => row.map(csvCell).join(",")).join("\n");
  downloadText(`douyin-live-online-${dateStamp()}.csv`, csv, "text/csv;charset=utf-8");
}

function exportGiftCsv() {
  const rows = [
    ["roomId", "capturedAt", "user", "giftName", "giftCount", "giftValue", "amount", "rawText", "title", "author", "url"],
    ...selectedGifts().map((event) => [
      event.roomId || "",
      event.capturedAt || "",
      event.user || "",
      event.giftName || "",
      event.giftCount || "",
      event.giftValue || "",
      event.amount || "",
      event.rawText || "",
      event.roomTitle || "",
      event.author || "",
      event.url || ""
    ])
  ];
  const csv = rows.map((row) => row.map(csvCell).join(",")).join("\n");
  downloadText(`douyin-live-gifts-${dateStamp()}.csv`, csv, "text/csv;charset=utf-8");
}

async function clearEvents() {
  if (!confirm("确定清空已采集的直播数据吗？")) return;
  const response = await chrome.runtime.sendMessage({ type: "CLEAR_EVENTS" });
  if (!response?.ok) alert(response?.error || "清空失败。");
}

function selectedEvents() {
  const events = state.selectedRoomId === "all"
    ? getRoomIds().flatMap((roomId) => state.eventsByRoom[roomId] || [])
    : state.eventsByRoom[state.selectedRoomId] || [];

  return [...events].sort((a, b) => new Date(b.capturedAt || 0) - new Date(a.capturedAt || 0));
}

function selectedGifts() {
  return selectedEvents().filter((event) => event.type === "gift");
}

function selectedSnapshots() {
  if (state.selectedRoomId === "all") {
    return getRoomIds()
      .flatMap((roomId) => state.snapshotsByRoom[roomId] || [])
      .sort((a, b) => new Date(b.capturedAt || 0) - new Date(a.capturedAt || 0));
  }
  return state.snapshotsByRoom[state.selectedRoomId] || [];
}

function selectedSnapshot() {
  const snapshots = selectedSnapshots();
  if (state.selectedRoomId !== "all") return snapshots[0] || null;
  return state.snapshot || snapshots[0] || null;
}

function getRoomIds() {
  return [...new Set([
    ...Object.keys(state.eventsByRoom),
    ...Object.keys(state.snapshotsByRoom),
    state.snapshot?.roomId
  ].filter(Boolean))].sort((a, b) => {
    if (a === state.snapshot?.roomId) return -1;
    if (b === state.snapshot?.roomId) return 1;
    return String(a).localeCompare(String(b));
  });
}

function chooseInitialRoom() {
  state.selectedRoomId = state.snapshot?.roomId || getRoomIds()[0] || "all";
}

function keepSelectedRoomValid() {
  if (state.selectedRoomId === "all") return;
  if (!getRoomIds().includes(state.selectedRoomId)) state.selectedRoomId = state.snapshot?.roomId || "all";
}

function normalizeRoomMap(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value;
}

function roomLabel(roomId) {
  const snapshot = (state.snapshotsByRoom[roomId] || [])[0];
  const title = snapshot?.title ? ` - ${snapshot.title}` : "";
  return `${roomId}${title}`;
}

function formatOnline(snapshot) {
  if (!snapshot) return "";
  if (typeof snapshot.onlineValue === "number") return `${snapshot.onlineValue.toLocaleString("zh-CN")} 人`;
  return snapshot.onlineText || "";
}

function formatLatestGift() {
  const latest = selectedGifts()[0];
  if (latest) {
    const parts = [
      latest.user,
      latest.giftName || latest.text || latest.rawText,
      latest.giftCount ? `x${latest.giftCount}` : "",
      latest.giftValue || latest.amount
    ].filter(Boolean);
    return parts.join(" ");
  }
  return selectedSnapshot()?.giftText || "";
}

function downloadText(filename, text, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function csvCell(value) {
  return `"${String(value || "").replace(/"/g, '""')}"`;
}

function typeLabel(type) {
  return {
    comment: "评论",
    gift: "礼物",
    system: "系统",
    metric: "指标"
  }[type] || "事件";
}

function dateStamp() {
  return new Date().toISOString().slice(0, 10);
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, "&#096;");
}

function isDouyinUrl(url = "") {
  try {
    return new URL(url).hostname.endsWith("douyin.com");
  } catch {
    return false;
  }
}

function probeDouyinLivePage() {
  const clean = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const findFirstIn = (texts, patterns) => {
    for (const text of texts) {
      for (const pattern of patterns) {
        const match = text.match(pattern);
        if (match) return match[0];
      }
    }
    return "";
  };
  const getRoomId = (url, bodyText) => {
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
    const fromText = bodyText.match(/(?:房间号|直播间)\s*[:：]?\s*(\d{5,})/);
    return fromText ? fromText[1] : "unknown";
  };
  const parseHumanNumber = (text) => {
    const match = clean(text).replace(/,/g, "").match(/([\d.]+)\s*([万千百十wW]?)/);
    if (!match) return null;
    const value = Number(match[1]);
    if (!Number.isFinite(value)) return null;
    const unit = match[2].toLowerCase();
    if (unit === "万" || unit === "w") return Math.round(value * 10000);
    if (unit === "千") return Math.round(value * 1000);
    if (unit === "百") return Math.round(value * 100);
    if (unit === "十") return Math.round(value * 10);
    return Math.round(value);
  };
  const getSmallVisibleTexts = () => {
    const selector = [
      "h1",
      "h2",
      "[class*='title']",
      "[class*='name']",
      "[class*='nick']",
      "[class*='user']",
      "[class*='author']",
      "[class*='host']",
      "[class*='online']",
      "[class*='audience']",
      "[class*='viewer']",
      "[class*='watch']",
      "[class*='count']",
      "[class*='number']",
      "[class*='living']",
      "[class*='live']",
      "[class*='room']",
      "[class*='gift']",
      "[aria-label]",
      "[title]",
      "[data-e2e]"
    ].join(",");
    return [...document.querySelectorAll(selector)]
      .map((element) => clean(element.innerText || element.textContent || element.getAttribute("aria-label") || ""))
      .filter((text) => text && text.length <= 160);
  };
  const findMetricFromElements = (selector, label) => {
    for (const element of document.querySelectorAll(selector)) {
      const text = clean(element.innerText || element.textContent || element.getAttribute("aria-label") || "");
      if (!text || text.length > 80) continue;
      if (/^[\d.,万wW千百十]+\s*人?$/.test(text) || /[\d.,万wW千百十]+\s*人?/.test(text)) {
        return `${label} ${text}`;
      }
    }
    return "";
  };
  const parseOnlineCandidate = (text) => {
    const normalized = clean(text);
    if (!normalized || normalized.length > 120) return null;
    if (/点赞|礼物|音浪|抖币|评论|弹幕|粉丝|关注|商品|红包|小时|分钟|秒|排名|热度榜/.test(normalized)) return null;

    const patterns = [
      /在线(?:观众|人数|用户)?\s*[:：]?\s*([\d.,万wW千百十]+)\s*人?/,
      /(?:当前|实时)?(?:观众|观看|看播|在看|围观|人气)\s*[:：]?\s*([\d.,万wW千百十]+)\s*人?/,
      /([\d.,万wW千百十]+)\s*(?:人)?(?:正在)?(?:观看|在看|围观|看播)/,
      /([\d.,万wW千百十]+)\s*人(?:在线|观看|在看|围观)/,
      /^([\d.,万wW千百十]+)\s*人?$/
    ];

    for (const pattern of patterns) {
      const match = normalized.match(pattern);
      if (!match) continue;
      const value = parseHumanNumber(match[1] || match[0]);
      if (typeof value !== "number") continue;
      if (value <= 0 || value > 100000000) continue;
      return {
        text: normalized,
        value,
        reason: pattern.source.includes("^") ? "数字候选" : "文本匹配"
      };
    }
    return null;
  };
  const collectOnlineCandidates = () => {
    const selector = [
      "[class*='online']",
      "[class*='audience']",
      "[class*='viewer']",
      "[class*='watch']",
      "[class*='count']",
      "[class*='number']",
      "[class*='living']",
      "[class*='live']",
      "[data-e2e*='online']",
      "[data-e2e*='audience']",
      "[data-e2e*='viewer']",
      "[data-e2e*='watch']",
      "[aria-label]",
      "[title]"
    ].join(",");
    const candidates = [];
    const seen = new Set();

    const addCandidate = (text, reason) => {
      const candidate = parseOnlineCandidate(text);
      if (!candidate || seen.has(candidate.text)) return;
      seen.add(candidate.text);
      candidates.push({ ...candidate, reason: reason || candidate.reason });
    };

    for (const element of document.querySelectorAll(selector)) {
      const attrText = [
        element.getAttribute("aria-label"),
        element.getAttribute("title"),
        element.getAttribute("data-e2e"),
        element.getAttribute("class")
      ].map(clean).filter(Boolean).join(" ");
      const text = clean(element.innerText || element.textContent || "");
      addCandidate(text, "元素文本");
      addCandidate(attrText, "属性文本");

      const parentText = clean(element.parentElement?.innerText || "");
      if (parentText.length <= 120) addCandidate(parentText, "父级文本");
    }

    for (const text of smallTexts) addCandidate(text, "小文本");

    return candidates.sort((a, b) => {
      const aKeyword = /在线|观众|观看|在看|人气/.test(a.text) ? 1 : 0;
      const bKeyword = /在线|观众|观看|在看|人气/.test(b.text) ? 1 : 0;
      return bKeyword - aKeyword || b.value - a.value;
    });
  };
  const classify = (text) => {
    if (/送出|赠送|礼物|音浪|打赏|小心心|嘉年华|玫瑰/.test(text)) return "gift";
    if (/进入直播间|来了|关注了主播|分享了直播间/.test(text)) return "system";
    if (/在线|观看|人气|点赞/.test(text)) return "metric";
    return "comment";
  };
  const looksLikeEvent = (text) => {
    if (!text || text.length < 2 || text.length > 220) return false;
    if (/隐私|协议|登录|验证码|cookie|下载|客户端/.test(text)) return false;
    return /[:：]|送出|赠送|进入直播间|关注了主播|分享了直播间|在线|观看|人气|点赞|弹幕|评论/.test(text);
  };
  const extractAmount = (text) => {
    const match = text.match(/(?:x|×|\*)\s*(\d+)|(\d+(?:\.\d+)?)\s*(?:音浪|抖币|元)/i);
    return match ? clean(match[1] || match[2]) : "";
  };
  const extractGiftDetail = (text) => {
    const normalized = clean(text);
    const userMatch = normalized.match(/^(.{1,40}?)(?:送出|赠送|打赏|送了|给主播送)/);
    const giftMatch = normalized.match(/(?:送出|赠送|送了|给主播送)\s*([^x×*\d，,。:：]{1,30})/);
    const countMatch = normalized.match(/(?:x|×|\*)\s*(\d+)|(\d+)\s*(?:个|份|组|朵|辆|架|颗|枚)/i);
    const valueMatch = normalized.match(/(\d+(?:\.\d+)?)\s*(音浪|抖币|元)/);

    return {
      user: clean(userMatch?.[1] || ""),
      giftName: clean(giftMatch?.[1] || ""),
      giftCount: clean(countMatch?.[1] || countMatch?.[2] || ""),
      giftValue: valueMatch ? `${valueMatch[1]}${valueMatch[2]}` : ""
    };
  };

  const bodyText = clean(document.body?.innerText || "");
  const smallTexts = getSmallVisibleTexts();
  const searchableTexts = [smallTexts.join("\n"), bodyText];
  const roomId = getRoomId(location.href, bodyText);
  const heading = clean(document.querySelector("h1")?.innerText || "");
  const title = heading && !/抖音|直播/.test(heading)
    ? heading
    : clean(document.title).replace(/ - 抖音$/, "").replace(/_抖音$/, "").replace(/抖音直播.*$/, "").trim() || "抖音直播监控";
  const labeledAuthor = findFirstIn(smallTexts, [
    /主播\s*[:：]?\s*([^\s｜|]{2,30})/,
    /作者\s*[:：]?\s*([^\s｜|]{2,30})/,
    /昵称\s*[:：]?\s*([^\s｜|]{2,30})/
  ]);
  const author = labeledAuthor
    ? labeledAuthor.replace(/^(主播|作者|昵称)\s*[:：]?/, "").trim()
    : smallTexts.find((text) => text.length >= 2 && text.length <= 30 && !/在线|观看|点赞|礼物|评论|弹幕|关注|直播|抖音/.test(text)) || "";
  const onlineCandidates = collectOnlineCandidates();
  const onlineText = findFirstIn(searchableTexts, [
    /在线(?:观众|人数)?\s*[:：]?\s*([\d.,万wW千百十]+)\s*人?/,
    /当前(?:观众|在线)?\s*[:：]?\s*([\d.,万wW千百十]+)\s*人/,
    /观看(?:人数)?\s*[:：]?\s*([\d.,万wW千百十]+)\s*人?/,
    /([\d.,万wW千百十]+)\s*(?:人)?(?:在看|围观|看播)/,
    /([\d.,万wW千百十]+)\s*(?:人)?(?:正在)?观看/,
    /([\d.,万wW千百十]+)\s*人看过/,
    /([\d.,万wW千百十]+)\s*人气/
  ]) || onlineCandidates[0]?.text || findMetricFromElements("[class*='online'], [class*='audience'], [class*='viewer'], [class*='watch'], [class*='count'], [class*='number'], [data-e2e*='online'], [data-e2e*='viewer']", "在线");

  const eventTexts = [...document.querySelectorAll('[class*="comment"], [class*="chat"], [class*="message"], [class*="danmu"], [class*="gift"], [class*="rank"], [data-e2e*="chat"], [data-e2e*="comment"]')]
    .map((element) => clean(element.innerText || element.textContent))
    .filter(looksLikeEvent)
    .slice(-80);

  return {
    snapshot: {
      roomId,
      title,
      author,
      roomUrl: location.href,
      onlineText,
      onlineValue: onlineCandidates[0]?.value ?? parseHumanNumber(onlineText),
      onlineCandidates,
      giftText: findFirstIn(searchableTexts, [
        /音浪\s*[:：]?\s*([\d.,万wW千百十]+)/,
        /本场\s*([\d.,万wW千百十]+)\s*音浪/,
        /打赏\s*[:：]?\s*([\d.,万wW千百十]+)/,
        /礼物\s*[:：]?\s*([\d.,万wW千百十]+)/
      ]) || findMetricFromElements("[class*='gift'], [class*='diamond'], [class*='score'], [data-e2e*='gift']", "礼物"),
      likesText: findFirstIn(searchableTexts, [
        /点赞\s*[:：]?\s*([\d.,万wW千百十]+)/,
        /([\d.,万wW千百十]+)\s*点赞/
      ])
    },
    events: eventTexts.map((rawText) => {
      const parts = rawText.split(/[:：]/);
      const type = classify(rawText);
      const giftDetail = type === "gift" ? extractGiftDetail(rawText) : {};
      return {
        roomId,
        roomTitle: title,
        author,
        type,
        rawText,
        text: parts.length > 1 ? clean(parts.slice(1).join(":")) : rawText,
        user: giftDetail.user || (parts.length > 1 ? clean(parts[0]).slice(0, 60) : ""),
        amount: extractAmount(rawText),
        giftName: giftDetail.giftName || "",
        giftCount: giftDetail.giftCount || "",
        giftValue: giftDetail.giftValue || "",
        capturedAt: new Date().toISOString()
      };
    })
  };
}
