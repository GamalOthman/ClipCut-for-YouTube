// Toolbar drop-down: marks for the YouTube video in the current tab, and the download queue.
const $ = (id) => document.getElementById(id);
let tabId = null;
let vstate = null;   // marks reported by the page
let jobs = null;
let info = null;

const fileName = (p) => (p ? p.split(/[\\/]/).pop() : "");

function bg(msg) {
  return new Promise((resolve) => chrome.runtime.sendMessage(msg, (a) => {
    resolve(chrome.runtime.lastError ? { ok: false, error: chrome.runtime.lastError.message } : (a || {}));
  }));
}
function page(msg) {
  return new Promise((resolve) => {
    if (tabId == null) return resolve(null);
    chrome.tabs.sendMessage(tabId, { type: "cmd", ...msg }, (a) => resolve(chrome.runtime.lastError ? null : a));
  });
}

function setMsg(text, kind) { const m = $("vmsg"); m.textContent = text || ""; m.className = "msg " + (kind || ""); }

// ---- this video --------------------------------------------------------------------------
function renderVideo() {
  const on = vstate && vstate.vid;
  $("video").classList.toggle("hide", !on);
  $("novideo").classList.toggle("hide", !!on);
  if (!on) return;
  $("vtitle").textContent = vstate.title || "";
  $("vtitle").title = vstate.title || "";
  for (const [id, t] of [["ts", vstate.start], ["te", vstate.end]]) {
    if (document.activeElement !== $(id)) $(id).value = t == null ? "" : fmt(t);
  }
  $("js").disabled = $("s-").disabled = $("s+").disabled = vstate.start == null;
  $("je").disabled = $("e-").disabled = $("e+").disabled = vstate.end == null;
  const any = vstate.start != null || vstate.end != null;
  $("preview").disabled = $("clear").disabled = !any;
  $("dl").disabled = !any;
  if (vstate.live === "now" && !$("vmsg").textContent) {
    setMsg("Live stream: times count from the stream start. A clip can be cut after the stream ends.", "warn");
  }
}

async function cmd(c, extra = {}) {
  const r = await page({ cmd: c, ...extra });
  if (!r) { setMsg("Reload the YouTube page (F5), then try again.", "err"); return null; }
  vstate = r;
  if (r.result && r.result.ok === false) setMsg(r.result.error, "err");
  else if (c !== "state") setMsg("");
  renderVideo();
  return r;
}

// ---- downloads ---------------------------------------------------------------------------
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

function when(ms) {
  const d = new Date(ms), time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time
    : d.toLocaleDateString([], { day: "numeric", month: "short" }) + ", " + time;
}

// What to save, for this video only. Settings holds the defaults.
function renderChoice() {
  $("res").classList.toggle("hide", $("mode").value === "audio" || !$("res").options.length);
}
function fillChoice() {
  const s = info && info.settings, picked = vstate || {};
  if (!s) return;
  $("mode").value = picked.mode || s.mode || "video";
  // a helper from before this choice existed sends no list: the choice stays hidden
  // and a page that can't tell which resolutions the video has gives the full list
  const top = picked.heights ? Math.max(...picked.heights) : Infinity;
  const list = (info.resolutions || []).filter((r) => r === "Best" || !picked.heights || picked.heights.includes(parseInt(r, 10)));
  $("res").replaceChildren(...list.map((r) => new Option(r === "Best" ? "Best quality" : r, r)));
  const want = picked.max_res || s.max_res;
  $("res").value = list.includes(want) ? want : list.find((r) => parseInt(r, 10) <= Math.min(top, parseInt(want, 10))) || "Best";
  renderChoice();
}
const maxRes = () => $("res").value || null;

let shown = "";
function renderHistory(list) {
  const now = JSON.stringify(list);
  if (now === shown) return;   // progress arrives often; redrawing would move the list while you scroll or click
  shown = now;
  $("past").classList.toggle("hide", !list.length);
  const box = $("history"), top = box.scrollTop;
  box.innerHTML = "";
  for (const h of list) {
    const ok = h.state === "ok", row = el("div", "h"), what = el("div", "what");
    what.appendChild(el("div", "name", ok ? fileName(h.file) || h.title : h.title)).title = ok ? h.file || h.title : h.title;
    what.appendChild(el("div", "sub", `${h.label} · ${when(h.time)}`));
    if (h.state === "error") what.appendChild(el("div", "why err", h.text || "Download failed.")).title = h.text || "";
    else what.appendChild(el("div", "why " + (ok ? "ok" : "muted"), ok ? "Saved" : "Cancelled"));
    const b = el("button", "small", ok ? "Show" : "Retry");
    b.title = ok ? "Show in folder" : "Download this again";
    b.onclick = async () => {
      if (ok) { bg({ type: "open", path: h.file || "" }); return; }
      b.disabled = true;
      await bg({ type: "retry", id: h.id });
    };
    row.append(what, b);
    box.appendChild(row);
  }
  box.scrollTop = top;
}

function renderJobs() {
  const box = $("jobs");
  box.innerHTML = "";
  const j = jobs || {};
  if (j.current) {
    const c = j.current, d = el("div", "job");
    d.appendChild(el("div", "name", c.title)).title = c.title;
    d.appendChild(el("div", "sub", c.label));
    const bar = el("div", "bar" + (typeof c.pct === "number" ? "" : " ind"));
    const fill = el("i"); if (typeof c.pct === "number") fill.style.width = c.pct + "%";
    bar.appendChild(fill); d.appendChild(bar);
    const row = el("div", "row");
    const pct = typeof c.pct === "number" ? " " + Math.floor(c.pct) + "%" : "";
    row.appendChild(el("span", "sub", c.text || `${c.stage || "Working"}…${pct}${c.detail ? " " + c.detail : ""}`)).style.flex = "1";
    const cancel = el("button", "small", "Cancel");
    cancel.onclick = () => bg({ type: "cancel", id: c.id });
    row.appendChild(cancel); d.appendChild(row);
    box.appendChild(d);
  }
  if (j.queue && j.queue.length) {
    box.appendChild(el("div", "sub muted", "Waiting:"));
    j.queue.forEach((q, i) => {
      const r = el("div", "q");
      r.appendChild(el("span", "name", `${i + 1}. ${q.title} (${q.label})`)).title = q.title;
      const x = el("button", "small", "✕"); x.title = "Remove from the queue";
      x.onclick = () => bg({ type: "cancel", id: q.id });
      r.appendChild(x); box.appendChild(r);
    });
  }
  if (!j.current && !(j.queue && j.queue.length)) box.appendChild(el("div", "empty", "Nothing downloading."));

  renderHistory(j.history || []);

  $("newver").hidden = !(info && info.newer);
  if (!$("newver").hidden) $("newver").firstChild.textContent = `ClipCut ${info.newer} is out. Get it`;
  const t = $("tools");
  t.className = "msg";
  t.textContent = "";
  if (info && info.ok === false) { t.className = "msg err"; t.textContent = info.error || "The helper isn't answering. Run ClipCut Setup again."; }
  else if (info && info.tools) {
    const missing = ["yt-dlp", "ffmpeg", "deno"].filter((k) => !info.tools[k]);
    if (missing.length) { t.className = "msg err"; t.textContent = "Missing: " + missing.join(", ") + ". Run ClipCut Setup again."; }
    else if (info.settings) {
      const s = info.settings;
      t.className = "msg muted";
      t.textContent = `${$("mode").value === "audio" ? s.audio_format + " " + s.audio_bitrate + " kbps" : (maxRes() || s.max_res) + " " + s.container} → ${info.dest_name || s.dest}`;
    }
  }
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "jobs") { jobs = msg.jobs; renderJobs(); }
});

// ---- buttons -----------------------------------------------------------------------------
$("settings").onclick = () => { chrome.runtime.openOptionsPage(); window.close(); };
$("ms").onclick = () => cmd("mark", { which: "start" });
$("me").onclick = () => cmd("mark", { which: "end" });
$("js").onclick = () => cmd("jump", { which: "start" });
$("je").onclick = () => cmd("jump", { which: "end" });
for (const [id, which] of [["ts", "start"], ["te", "end"]]) {
  const shownTime = () => (vstate && vstate[which] != null ? fmt(vstate[which]) : "");
  timeField($(id), async () => {
    if ($(id).value === shownTime()) return;
    await cmd("set", { which, pos: parseTime($(id).value) });
    if (parseTime($(id).value) !== parseTime(shownTime())) $(id).value = shownTime();   // refused
  });
}
$("s-").onclick = () => cmd("nudge", { which: "start", delta: -1 });
$("s+").onclick = () => cmd("nudge", { which: "start", delta: 1 });
$("e-").onclick = () => cmd("nudge", { which: "end", delta: -1 });
$("e+").onclick = () => cmd("nudge", { which: "end", delta: 1 });
$("preview").onclick = () => cmd("preview");
$("clear").onclick = () => cmd("clear");
$("mode").onchange = $("res").onchange = () => {
  renderChoice();
  renderJobs();
  page({ cmd: "choose", mode: $("mode").value, max_res: maxRes() });   // kept while this video is open
};
$("forget").onclick = () => bg({ type: "clear_history" });
async function download(whole) {
  const r = await cmd("download", { whole, mode: $("mode").value, max_res: maxRes() });
  if (r && r.result && r.result.ok) setMsg(r.result.position >= 1 ? `Added to the queue (#${r.result.position}).` : "Download started.", "ok");
}
$("dl").onclick = () => download(false);
$("whole").onclick = () => download(true);

// ---- start -------------------------------------------------------------------------------
(async () => {
  const from = Number(new URLSearchParams(location.search).get("tab"));   // set when it opened as a small window
  const [tab] = from ? [await chrome.tabs.get(from).catch(() => null)] : await chrome.tabs.query({ active: true, currentWindow: true });
  if (from) setInterval(() => cmd("state"), 700);   // the marks can be dragged while this window is open
  const onYouTube = tab && /^https?:\/\/(www|m)\.youtube\.com\//.test(tab.url || "");
  if (onYouTube) {
    tabId = tab.id;
    const r = await page({ cmd: "state" });
    if (r) vstate = r;
    else $("novideo-text").textContent = "Reload this YouTube page (F5) so the extension can work on it.";
  }
  renderVideo();
  const h = await bg({ type: "hello", from: "popup" });
  info = h.info || (h.ok === false ? h : null);
  jobs = h.jobs || null;
  fillChoice();
  renderJobs();
})();
