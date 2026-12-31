// Background service worker: talks to the helper on the PC (native messaging), runs a queue
// of downloads one at a time, shows progress on the toolbar icon, notifies when done,
// and adds "Download whole video" (or only its audio) to the right-click menu on YouTube links.

const HOST = "com.ytclip.helper";
let port = null;            // connection to the helper (keeps this worker alive while open)
let info = null;            // last helper status (tools, settings)
let infoTime = 0;
let nextReq = 1;
const pending = new Map();  // request id -> {resolve, timer}

let current = null;         // the running download
const queue = [];           // waiting downloads
let history = [];           // finished downloads, newest first (ok / error / cancelled)
const KEEP = 50;            // how many of them to remember
let unseen = null;          // result the popup hasn't shown yet: "ok" | "error" (an error wins)
let nextJob = Date.now();   // ids stay unique when the browser restarts, because the history is kept
const notified = new Map(); // notification id -> file path

// ---- helper connection ----------------------------------------------------------------
function hostError(message) {
  const m = message || "";
  if (/not found/i.test(m)) return "The helper isn't installed. Run ClipCut Setup, then reload this page.";
  if (/forbidden/i.test(m)) return "The helper doesn't accept this extension. Run ClipCut Setup again.";
  if (/exited/i.test(m)) return "The helper stopped unexpectedly. Run ClipCut Setup again.";
  return "Helper error: " + m;
}

function getPort() {
  if (port) return port;
  port = chrome.runtime.connectNative(HOST);
  port.onMessage.addListener(onHostMessage);
  port.onDisconnect.addListener(() => {
    const err = hostError((chrome.runtime.lastError && chrome.runtime.lastError.message) || "Native host has exited.");
    port = null;
    info = null;
    for (const p of pending.values()) { clearTimeout(p.timer); p.resolve({ ok: false, error: err }); }
    pending.clear();
    if (current) finish("error", null, err);
  });
  return port;
}

function onHostMessage(m) {
  if (m.type === "reply") {
    const p = pending.get(m.id);
    if (p) {
      pending.delete(m.id);
      clearTimeout(p.timer);
      m.newer = newerVersion(m.latest);
      if (m.settings) { info = { ok: true, ...m }; infoTime = Date.now(); }
      p.resolve({ ok: m.ok !== false, ...m, error: m.ok === false ? m.message : undefined });
    }
    return;
  }
  if (!current) return;
  if (m.type === "progress") {
    current.pct = m.pct;
    current.stage = m.stage;
    current.detail = m.detail || "";
    current.text = null;
  } else if (m.type === "status") {
    current.text = m.text;
  } else if (m.type === "done") {
    finish(m.result, m.file, m.message);
    return;
  } else {
    return;
  }
  update();
}

function request(msg, timeout = 15000) {
  return new Promise((resolve) => {
    const id = nextReq++;
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ ok: false, error: "The helper didn't answer. Run ClipCut Setup again." });
    }, timeout);
    pending.set(id, { resolve, timer });
    try {
      getPort().postMessage({ ...msg, id });
    } catch (e) {
      clearTimeout(timer);
      pending.delete(id);
      resolve({ ok: false, error: hostError(e.message) });
    }
  });
}

// the newest ClipCut version if it is newer than this one, else null
function newerVersion(latest) {
  const a = String(latest || "").split(".").map(Number);
  const b = chrome.runtime.getManifest().version.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i] ? latest : null;
  return null;
}

async function ping() {
  if (info && Date.now() - infoTime < 20000) return info;
  const answer = await request({ type: "ping" });
  if (answer.ok) { info = answer; infoTime = Date.now(); }
  return answer;
}

// ---- history ----------------------------------------------------------------------------
// Kept in the browser's own storage on this PC. "unfinished" is a copy of the running and waiting
// downloads: if the browser closes, they come back as failed ones that can be retried.
const loaded = chrome.storage.local.get({ history: [], unfinished: [] }).then((s) => {
  const cut = s.unfinished.map((j) => ({ ...j, state: "error", file: null, time: j.time || Date.now(),
    text: "The browser or ClipCut was closed before this finished." }));
  history = [...history, ...cut.reverse(), ...s.history].slice(0, KEEP);
  if (cut.length) save();
}).catch(() => {});

// Only what the list shows and Retry needs.
function record(j) {
  return { id: j.id, vid: j.vid, start: j.start, end: j.end, start_at: j.start_at, end_at: j.end_at, duration: j.duration, mode: j.mode, max_res: j.max_res, live: j.live,
    title: j.title, label: j.label, state: j.state, text: j.text, file: j.file, time: j.time };
}

function save() {
  loaded.then(() => chrome.storage.local.set({
    history: history.filter((j) => !j.private).map(record),
    unfinished: [current, ...queue].filter((j) => j && !j.private).map(record),
  })).catch(() => {});
}

async function retry(id) {
  await loaded;
  const i = history.findIndex((j) => j.id === id && j.state !== "ok");
  if (i < 0) return { ok: false, error: "This download is no longer in the history." };
  const [job] = history.splice(i, 1);   // it comes back with its new result
  return enqueue(job, job.private);
}

// ---- queue ------------------------------------------------------------------------------
async function cookieText() {
  const cookies = await chrome.cookies.getAll({ domain: "youtube.com" });
  const lines = ["# Netscape HTTP Cookie File"];
  for (const c of cookies) {
    const sub = c.domain.startsWith(".") ? "TRUE" : "FALSE";
    const exp = c.expirationDate ? Math.floor(c.expirationDate) : 0;
    lines.push([c.domain, sub, c.path, c.secure ? "TRUE" : "FALSE", exp, c.name, c.value].join("\t"));
  }
  return lines.join("\n") + "\n";
}

function enqueue(msg, isPrivate) {
  const job = {
    id: nextJob++, vid: msg.vid, url: "https://www.youtube.com/watch?v=" + msg.vid,
    start: msg.start ?? null, end: msg.end ?? null, start_at: msg.start_at ?? null, end_at: msg.end_at ?? null, duration: msg.duration ?? null,
    mode: msg.mode || null, max_res: msg.max_res || null, live: msg.live || null, diag: msg.diag || null,
    title: msg.title || "YouTube video", label: msg.label || "whole video",
    state: "queued", pct: null, stage: "", detail: "", text: null, file: null,
    time: Date.now(), private: !!isPrivate,   // from a private window: listed until the browser closes, never stored
  };
  queue.push(job);
  startNext();
  save();
  update();
  return { ok: true, id: job.id, position: current === job ? 0 : queue.indexOf(job) + 1 };
}

async function startNext() {
  if (current || !queue.length) return;
  current = queue.shift();
  current.state = "running";
  current.stage = "Starting";
  update();
  const job = current;
  let cookies = "";
  try { cookies = await cookieText(); } catch (e) { /* download without sign-in */ }
  if (current !== job) return;   // cancelled meanwhile
  try {
    getPort().postMessage({
      private: job.private,   // keeps it out of the helper's log
      type: "download", url: job.url, start: job.start, end: job.end, start_at: job.start_at, end_at: job.end_at, duration: job.duration,
      mode: job.mode, max_res: job.max_res, live: job.live, diag: job.diag, cookies,
    });
  } catch (e) {
    finish("error", null, hostError(e.message));
  }
}

function finish(result, file, message) {
  const job = current;
  if (!job) return;
  current = null;
  job.state = result;                 // "ok" | "error" | "cancelled"
  job.file = file || null;
  job.text = result === "ok" ? null : (message || (result === "cancelled" ? "Cancelled." : "Download failed."));
  if (result === "ok") job.pct = 100;
  job.time = Date.now();
  history.unshift(job);
  history.length = Math.min(history.length, KEEP);
  if (result === "error") unseen = "error";
  else if (result === "ok" && !unseen) unseen = "ok";
  save();
  notify(job);
  update();
  startNext();
}

function cancel(id) {
  if (current && (id == null || id === current.id)) {
    if (port) port.postMessage({ type: "cancel" });
    else finish("cancelled", null, null);
    return;
  }
  const i = queue.findIndex((j) => j.id === id);
  if (i >= 0) { queue.splice(i, 1); save(); update(); }
}

// ---- what the user sees: badge, notification, open popup ---------------------------------
function snapshot() {
  const pick = (j) => j && { id: j.id, vid: j.vid, title: j.title, label: j.label, state: j.state, pct: j.pct,
    stage: j.stage, detail: j.detail, text: j.text, file: j.file, time: j.time };
  return { current: pick(current), queue: queue.map(pick), history: history.map(pick) };
}

let badgeTimer = null;
function update() {
  let text = "", color = "#d93025";
  if (current) {
    text = typeof current.pct === "number" ? Math.floor(current.pct) + "%" : "...";
  } else if (unseen === "ok") {
    text = "✓"; color = "#188038";
  } else if (unseen === "error") {
    text = "!";
  }
  chrome.action.setBadgeBackgroundColor({ color }).catch(() => {});
  chrome.action.setBadgeText({ text }).catch(() => {});
  clearTimeout(badgeTimer);
  if (!current && unseen === "ok") {
    badgeTimer = setTimeout(() => { unseen = null; update(); }, 60000);
  }
  chrome.runtime.sendMessage({ type: "jobs", jobs: snapshot() }).catch(() => {});
}

async function notify(job) {
  if (job.state === "cancelled") return;
  const { notify: on } = await chrome.storage.local.get({ notify: true });
  if (!on) return;
  const id = "ytclip-" + job.id;
  const name = job.file ? job.file.split(/[\\/]/).pop() : job.title;
  chrome.notifications.create(id, {
    type: "basic", iconUrl: "icons/icon128.png", priority: 1,
    title: job.state === "ok" ? "Clip saved" : "Download failed",
    message: job.state === "ok" ? name + "\nClick to show it in the folder." : (job.title + "\n" + (job.text || "")),
  }).catch(() => {});
  if (job.state === "ok") notified.set(id, job.file || "");
}

chrome.notifications.onClicked.addListener((id) => {
  if (!notified.has(id)) return;
  try { getPort().postMessage({ type: "open", path: notified.get(id) }); } catch (e) { /* ignore */ }
  chrome.notifications.clear(id);
});

// ---- the Download button on the page ------------------------------------------------------
let dropWindow = null;
async function openDropdown(tab) {
  try {
    await chrome.action.openPopup({ windowId: tab.windowId });
  } catch (e) {   // browsers before version 127 don't allow it: show the same drop-down in a small window
    if (dropWindow != null) chrome.windows.remove(dropWindow).catch(() => {});
    const w = await chrome.windows.create({ url: `popup.html?tab=${tab.id}`, type: "popup", width: 360, height: 620 });
    dropWindow = w.id;
  }
  return { ok: true };
}

// ---- right-click menu -------------------------------------------------------------------
function videoIdFrom(url) {
  try {
    const u = new URL(url);
    if (u.hostname === "youtu.be") return u.pathname.slice(1, 12) || null;
    if (u.pathname === "/watch") return u.searchParams.get("v");
    const m = u.pathname.match(/^\/(?:shorts|live)\/([\w-]{6,})/);
    return m ? m[1] : null;
  } catch (e) { return null; }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    // the browser groups these two under one "ClipCut for YouTube" entry
    for (const [suffix, title] of [["", "Download whole video"], ["-audio", "Download whole video, audio only"]]) {
      chrome.contextMenus.create({
        id: "ytclip-link" + suffix, title, contexts: ["link"],
        targetUrlPatterns: ["*://*.youtube.com/watch*", "*://*.youtube.com/shorts/*", "*://youtu.be/*"],
      });
      chrome.contextMenus.create({
        id: "ytclip-page" + suffix, title, contexts: ["page", "video"],
        documentUrlPatterns: ["*://*.youtube.com/watch*", "*://*.youtube.com/shorts/*"],
      });
    }
  });
});

chrome.contextMenus.onClicked.addListener(async (data, tab) => {
  const vid = videoIdFrom(data.linkUrl || data.pageUrl || "");
  if (!vid) return;
  let mode = "audio";
  if (!String(data.menuItemId).endsWith("-audio")) {   // not the audio item: use the default from Settings
    const st = await ping();
    mode = st && st.settings ? st.settings.mode : "video";
  }
  const title = data.linkUrl ? (data.selectionText || "YouTube video " + vid) : "YouTube video " + vid;
  enqueue({ vid, mode, title, label: mode === "audio" ? "whole video, audio only" : "whole video" },
    tab && tab.incognito);
});

// ---- messages from the popup, the page and the Settings page ----------------------------
chrome.runtime.onMessage.addListener((msg, sender, send) => {
  switch (msg.type) {
    case "hello":
      if (msg.from === "popup" && unseen) { unseen = null; update(); }
      Promise.all([ping(), loaded]).then(([answer]) => send({ info: answer, jobs: snapshot() }));
      return true;
    case "download":
      send(enqueue(msg, sender.tab && sender.tab.incognito));
      return false;
    case "cancel":
      cancel(msg.id ?? null);
      send({ ok: true });
      return false;
    case "retry":
      retry(msg.id).then(send);
      return true;
    case "clear_history":
      loaded.then(() => { history = []; unseen = null; save(); update(); send({ ok: true }); });
      return true;
    case "open":
      try { getPort().postMessage({ type: "open", path: msg.path || "" }); } catch (e) { /* ignore */ }
      send({ ok: true });
      return false;
    case "open_dropdown":
      openDropdown(sender.tab).then(send, (e) => send({ ok: false, error: e.message }));
      return true;
    case "open_options":
      chrome.runtime.openOptionsPage();
      send({ ok: true });
      return false;
    case "get_settings":
      request({ type: "get_settings" }).then(send);
      return true;
    case "set_settings":
      info = null;
      request({ type: "set_settings", settings: msg.settings }).then(send);
      return true;
    case "choose_folder":
      request({ type: "choose_folder" }, 15 * 60 * 1000).then(send);
      return true;
    case "update_tools":
      request({ type: "update_tools" }, 11 * 60 * 1000).then(send);
      return true;
    default:
      return false;
  }
});

// first install: show that it worked, whether the helper answers, and what to do next
chrome.runtime.onInstalled.addListener((d) => {
  if (d.reason === "install") chrome.tabs.create({ url: "welcome.html" });
});
