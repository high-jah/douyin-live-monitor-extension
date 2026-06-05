(() => {
if (window.__douyinLiveMonitorInstalled) return;
window.__douyinLiveMonitorInstalled = true;

const BATCH_SIZE = 20;
const FLUSH_INTERVAL_MS = 2000;
const seen = new Set();
const queue = [];

let snapshotTimer = null;
let flushTimer = null;
let domObserver = null;
let stopped = false;
let currentRoom = {
  roomId: "",
  title: "",
  author: ""
};

function init() {
  watchLiveDom();
  collectSnapshot();
  snapshotTimer = window.setInterval(collectSnapshot, 5000);
  flushTimer = window.setInterval(flushQueue, FLUSH_INTERVAL_MS);
}

function watchLiveDom() {
  domObserver = new MutationObserver((mutations) => {
    if (stopped) return;
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        scanNode(node);
      }
    }
  });

  domObserver.observe(document.documentElement, {
    childList: true,
    subtree: true
  });

  scanNode(document.body);
}

function scanNode(node) {
  if (!node || node.nodeType !== Node.ELEMENT_NODE) return;

  const element = /** @type {Element} */ (node);
  const candidates = [
    element,
    ...element.querySelectorAll('[class*="comment"], [class*="chat"], [class*="message"], [class*="danmu"], [class*="gift"], [class*="rank"], [data-e2e*="chat"], [data-e2e*="comment"]')
  ];

  for (const candidate of candidates) {
    const text = clean(candidate.innerText || candidate.textContent);
    if (!looksLikeEvent(text)) continue;
    enqueue(parseEvent(text));
  }
}

function enqueue(event) {
  const key = `${event.type}:${event.rawText}`;
  if (seen.has(key)) return;
  seen.add(key);
  if (seen.size > 10000) {
    const first = seen.values().next().value;
    seen.delete(first);
  }

  queue.push(event);
  if (queue.length >= BATCH_SIZE) flushQueue();
}

function flushQueue() {
  if (stopped || !queue.length) return;
  const events = queue.splice(0, queue.length);
  safeSendMessage({
    type: "LIVE_EVENT_BATCH",
    payload: {
      roomId: currentRoom.roomId || getRoomId(location.href, ""),
      events
    }
  });
}

function collectSnapshot() {
  if (stopped) return;

  try {
    const bodyText = clean(document.body?.innerText || "");
    const smallTexts = getSmallVisibleTexts();
    const searchableTexts = [smallTexts.join("\n"), bodyText];
    const roomId = getRoomId(location.href, bodyText);
    const title = getLiveTitle(bodyText);
    const author = getLiveAuthor(smallTexts);
    const onlineText = findOnlineText(searchableTexts);
    const onlineValue = parseHumanNumber(onlineText);

    currentRoom = { roomId, title, author };

    const snapshot = {
      roomId,
      title,
      author,
      roomUrl: location.href,
      onlineText,
      onlineValue,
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
    };

    safeSendMessage({ type: "LIVE_SNAPSHOT", payload: snapshot });
  } catch (error) {
    if (String(error?.message || error).includes("Extension context invalidated")) shutdown();
  }
}

function parseEvent(rawText) {
  const text = clean(rawText);
  const type = classify(text);
  const parts = text.split(/[:：]/);

  return {
    roomId: currentRoom.roomId || getRoomId(location.href, ""),
    roomTitle: currentRoom.title,
    author: currentRoom.author,
    type,
    rawText: text,
    text: parts.length > 1 ? clean(parts.slice(1).join(":")) : text,
    user: parts.length > 1 ? clean(parts[0]).slice(0, 60) : "",
    amount: extractAmount(text),
    capturedAt: new Date().toISOString()
  };
}

function findOnlineText(searchableTexts) {
  return findFirstIn(searchableTexts, [
    /在线(?:观众|人数)?\s*[:：]?\s*([\d.,万wW千百十]+)\s*人?/,
    /当前(?:观众|在线)?\s*[:：]?\s*([\d.,万wW千百十]+)\s*人/,
    /观看(?:人数)?\s*[:：]?\s*([\d.,万wW千百十]+)\s*人?/,
    /([\d.,万wW千百十]+)\s*(?:人)?(?:正在)?观看/,
    /([\d.,万wW千百十]+)\s*人看过/,
    /([\d.,万wW千百十]+)\s*人气/
  ]) || findMetricFromElements("[class*='online'], [class*='viewer'], [class*='watch'], [data-e2e*='online'], [data-e2e*='viewer']", "在线");
}

function classify(text) {
  if (/送出|赠送|礼物|音浪|打赏|小心心|嘉年华|玫瑰/.test(text)) return "gift";
  if (/进入直播间|来了|关注了主播|分享了直播间/.test(text)) return "system";
  if (/在线|观看|人气|点赞/.test(text)) return "metric";
  return "comment";
}

function looksLikeEvent(text) {
  if (!text || text.length < 2 || text.length > 220) return false;
  if (/隐私|协议|登录|验证码|cookie|下载|客户端/.test(text)) return false;
  return /[:：]|送出|赠送|进入直播间|关注了主播|分享了直播间|在线|观看|人气|点赞|弹幕|评论/.test(text);
}

function extractAmount(text) {
  const match = text.match(/(?:x|×|\*)\s*(\d+)|(\d+(?:\.\d+)?)\s*(?:音浪|抖币|元)/i);
  return match ? clean(match[1] || match[2]) : "";
}

function getSmallVisibleTexts() {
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
    "[class*='viewer']",
    "[class*='watch']",
    "[class*='room']",
    "[class*='gift']",
    "[data-e2e]"
  ].join(",");

  return [...document.querySelectorAll(selector)]
    .map((element) => clean(element.innerText || element.textContent))
    .filter((text) => text && text.length <= 120);
}

function findMetricFromElements(selector, label) {
  const elements = [...document.querySelectorAll(selector)];
  for (const element of elements) {
    const text = clean(element.innerText || element.textContent || element.getAttribute("aria-label") || "");
    if (!text || text.length > 80) continue;
    if (/^[\d.,万wW千百十]+\s*人?$/.test(text) || /[\d.,万wW千百十]+\s*人?/.test(text)) {
      return `${label} ${text}`;
    }
  }
  return "";
}

function getRoomId(url, bodyText) {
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
}

function parseHumanNumber(text) {
  const match = clean(text).match(/([\d.]+)\s*([万千百十wW]?)/);
  if (!match) return null;

  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;

  const unit = match[2].toLowerCase();
  if (unit === "万" || unit === "w") return Math.round(value * 10000);
  if (unit === "千") return Math.round(value * 1000);
  if (unit === "百") return Math.round(value * 100);
  if (unit === "十") return Math.round(value * 10);
  return Math.round(value);
}

function getLiveTitle(bodyText) {
  const heading = clean(document.querySelector("h1")?.innerText || "");
  if (heading && !/抖音|直播/.test(heading)) return heading;

  const title = clean(document.title)
    .replace(/ - 抖音$/, "")
    .replace(/_抖音$/, "")
    .replace(/抖音直播.*$/, "")
    .trim();
  if (title) return title;

  const match = bodyText.match(/直播主题\s*[:：]\s*([^\n]{2,60})/);
  return match ? clean(match[1]) : "抖音直播监控";
}

function getLiveAuthor(texts) {
  const labeled = findFirstIn(texts, [
    /主播\s*[:：]?\s*([^\s｜|]{2,30})/,
    /作者\s*[:：]?\s*([^\s｜|]{2,30})/,
    /昵称\s*[:：]?\s*([^\s｜|]{2,30})/
  ]);
  if (labeled) return labeled.replace(/^(主播|作者|昵称)\s*[:：]?/, "").trim();

  const candidate = texts.find((text) => {
    if (text.length < 2 || text.length > 30) return false;
    if (/在线|观看|点赞|礼物|评论|弹幕|关注|直播|抖音/.test(text)) return false;
    return true;
  });
  return candidate || "";
}

function findFirstIn(texts, patterns) {
  for (const text of texts) {
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match) return match[0];
    }
  }
  return "";
}

function clean(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function safeSendMessage(message) {
  try {
    if (stopped || !chrome?.runtime?.id) return;
    chrome.runtime.sendMessage(message, () => {
      try {
        if (chrome.runtime.lastError) {
          const messageText = chrome.runtime.lastError.message || "";
          if (messageText.includes("Extension context invalidated")) shutdown();
        }
      } catch {
        shutdown();
      }
    });
  } catch {
    shutdown();
  }
}

function shutdown() {
  stopped = true;
  queue.length = 0;
  if (snapshotTimer) window.clearInterval(snapshotTimer);
  if (flushTimer) window.clearInterval(flushTimer);
  domObserver?.disconnect();
  window.__douyinLiveMonitorInstalled = false;
}
})();
