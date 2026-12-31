// Runs on youtube.com. Adds a small scissors button to the video player (styled like YouTube's
// own buttons). It shows the clip on the progress bar: a yellow band with a start and an end you
// can drag, a small time box above each, and a Download button that opens the toolbar drop-down.
// The [ and ] keys mark too. Nothing else appears on the page unless you use it. The toolbar
// drop-down (popup.js) controls the same marks and has all the options.
(() => {
  if (window.__ytclipLoaded) return;
  window.__ytclipLoaded = true;

  const st = { vid: null, start: null, end: null, live: null, offset: 0, diag: {}, previewEnd: null,
    open: false,                          // the draggable marks are showing
    chosen: { start: false, end: false }, // set by the user, not just placed there to begin with
    bar: null,                            // live now: what the progress bar covers, see readBar
    zero: {},                             // live now: the clock time (s since 1970) of position 0, measured at each mark
    mode: null, max_res: null };   // picked in the drop-down for this video; null = as in Settings
  const CLIP = 30;      // seconds between the marks to begin with
  const NOT_LIVE = "The stream is still running, so it can't be saved whole. Mark a part of it, or wait until it ends.";

  // ---- helpers -------------------------------------------------------------
  const alive = () => { try { return !!chrome.runtime.id; } catch (e) { return false; } };

  function send(msg) {
    return new Promise((resolve) => {
      if (!alive()) return resolve({ ok: false, error: "The extension was updated. Reload this page." });
      try {
        chrome.runtime.sendMessage(msg, (answer) => {
          if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
          else resolve(answer || {});
        });
      } catch (e) {
        resolve({ ok: false, error: "The extension was updated. Reload this page." });
      }
    });
  }

  function videoId() {
    const u = new URL(location.href);
    if (u.pathname === "/watch") return u.searchParams.get("v");
    const m = u.pathname.match(/^\/(?:shorts|live)\/([\w-]{6,})/);
    return m ? m[1] : null;
  }
  const isShorts = () => location.pathname.startsWith("/shorts/");

  function getPlayer() {
    if (isShorts()) {
      return document.querySelector("ytd-reel-video-renderer[is-active] .html5-video-player") ||
             document.querySelector("#shorts-player");
    }
    return document.getElementById("movie_player");
  }
  function getVideo() {
    const p = getPlayer();
    return (p && p.querySelector("video")) || document.querySelector("video");
  }

  const title = () => document.title.replace(/^\(\d+\)\s*/, "").replace(/\s*-\s*YouTube\s*$/, "") || "YouTube video";

  // Ask page.js (inside the YouTube page) for the player's live-stream details.
  let reqId = 0;
  function askPage() {
    return new Promise((resolve) => {
      const id = String(++reqId);
      const onRes = (e) => {
        let data;
        try { data = JSON.parse(e.detail); } catch (err) { return; }
        if (data.id !== id) return;
        window.removeEventListener("ytclip-res", onRes);
        clearTimeout(timer);
        resolve(data);
      };
      const timer = setTimeout(() => { window.removeEventListener("ytclip-res", onRes); resolve(null); }, 600);
      window.addEventListener("ytclip-res", onRes);
      window.dispatchEvent(new CustomEvent("ytclip-req", { detail: id }));
    });
  }

  // Position in the stream. While it is live, the video element counts from a moment of its own;
  // YouTube's player knows the real position, which is also the one in the recording afterwards.
  function streamPosition(i) {
    if (!(i.isLiveNow || i.isLive)) return { pos: i.current, method: i.isLiveContent ? "replay" : "video" };
    if (i.ps && i.ps.current != null) return { pos: i.ps.current, method: "player" };
    return { pos: i.current, method: "media-only" };
  }
  // Live now: when the moment on the screen was broadcast, in seconds since 1970. The helper finds
  // the clip by this, because a stream that broke off for a while has holes.
  function broadcastTime(i) {
    const t = i.ps && i.ps.ingestionTime;
    return t && t > 1e9 && t <= i.now + 60 ? t : null;
  }
  // Live now: the part that can be rewound to, in the video element's time. Its own "seekable" is
  // of no use: it goes on for an hour past what has been broadcast.
  function readBar(i) {
    const s = i && i.ps;
    if (!s || i.current == null || s.current == null || s.seekableStart == null || s.seekableEnd == null) return;
    const shift = s.current - i.current;
    st.bar = { lo: s.seekableStart - shift, hi: s.seekableEnd - shift };
  }
  async function measure(which, vid) {   // after the video moved to a mark
    const i = await askPage();
    if (!i || i.error || i.ad || i.current == null || st.vid !== vid || st.live !== "now") return;
    const t = broadcastTime(i);
    if (t) st.zero[which] = t - i.current - st.offset;
  }
  // stream position -> the video element's own time (they differ only on live-now streams)
  const mediaTime = (pos) => (st.live === "now" ? pos - st.offset : pos);
  const adShowing = () => { const p = getPlayer(); return !!p && p.classList.contains("ad-showing"); };

  // the part of the video element's time that the progress bar covers, or null
  function range() {
    const v = getVideo();
    let lo = 0, hi = null;
    if (st.live === "now") {
      if (st.bar) ({ lo, hi } = st.bar);   // the rewindable part
    } else if (v && isFinite(v.duration) && v.duration > 0) {
      hi = v.duration;
    }
    return hi != null && hi > lo ? { lo, hi } : null;
  }
  // a live stream keeps growing; this is how far it is now
  function liveEdge() {
    const r = st.live === "now" && range();
    return r ? r.hi + st.offset : Infinity;
  }
  // the last position that can be marked
  function lastPos() {
    const r = st.live === "now" ? null : range();
    return r ? r.hi : Infinity;
  }

  // ---- styles for the few things we put on the page -----------------------------------------
  // Colors of the marks per theme (Settings > Look): mark, mark while hovered, its grip line, times, box, Download button.
  const THEMES = {
    classic: ["#ffc400", "#ffd84d", "#5a4300", "#ffd84d", "rgba(28,28,28,.92)", "#d93025"],
    ice: ["#5ad1ff", "#a5e8ff", "#063a52", "#a5e8ff", "rgba(10,28,46,.92)", "linear-gradient(100deg,#0369a1,#4f46e5)"],
    fire: ["#ffa01f", "#ffc05c", "#5a2100", "#ffc88a", "rgba(44,17,9,.92)", "linear-gradient(100deg,#c2410c,#d61f3a)"],
  };
  const colors = document.createElement("style");
  function setTheme(name) {
    const c = THEMES[name] || THEMES.classic;
    colors.textContent = `:root { ${["mark", "hover", "line", "time", "box", "go"].map((k, i) => `--ytclip-${k}:${c[i]};`).join(" ")} }`;
  }
  setTheme("classic");
  (document.head || document.documentElement).appendChild(colors);
  chrome.storage.local.get({ theme: "classic" }, (d) => setTheme(d && d.theme));
  chrome.storage.onChanged.addListener((c) => { if (c.theme) setTheme(c.theme.newValue); });

  const style = document.createElement("style");
  style.id = "ytclip-style";
  style.textContent = `
    .ytclip-btn { display:inline-flex !important; align-items:center; justify-content:center; vertical-align:top;
      background:transparent !important; border:0 !important; box-shadow:none !important; }
    .ytclip-btn svg { width:100%; height:100%; }
    .ytclip-btn.has-marks svg .blade, .ytclip-float.has-marks svg .blade { stroke:var(--ytclip-mark); }
    .ytclip-float { position:absolute; top:10px; left:10px; z-index:61; width:36px; height:36px; border:0; border-radius:50%;
      background:rgba(0,0,0,.55); cursor:pointer; opacity:0; transition:opacity .2s; padding:4px; }
    .html5-video-player:hover .ytclip-float, .ytclip-float.has-marks { opacity:1; }
    .ytclip-clip { position:absolute; z-index:70; height:0; direction:ltr; pointer-events:none; text-shadow:none;
      font:12px/1 Roboto, Arial, sans-serif; color:#fff; transition:opacity .2s; }
    .ytclip-clip * { box-sizing:border-box; }
    .ytp-autohide > .ytclip-clip:not(:hover):not(.drag):not(:has(:focus-visible)) { opacity:0; }
    .ytp-autohide > .ytclip-clip:not(:hover):not(.drag):not(:has(:focus-visible)) * { pointer-events:none; }
    .ad-showing > .ytclip-clip { display:none; }
    .ytclip-track { position:absolute; left:0; right:0; top:-2px; height:4px; border-radius:2px; background:rgba(255,255,255,.4); display:none; }
    .ytclip-track i { position:absolute; top:0; bottom:0; background:var(--ytclip-mark); }
    .ytclip-clip.own .ytclip-track { display:block; }
    .ytclip-grip { position:absolute; top:-15px; width:14px; height:30px; pointer-events:auto; cursor:ew-resize; touch-action:none; outline:0; }
    .ytclip-grip::before { content:""; position:absolute; inset:2px 0 2px 2px; border-radius:5px 0 0 5px; box-shadow:0 0 3px rgba(0,0,0,.6);
      background:linear-gradient(var(--ytclip-line),var(--ytclip-line)) center/2px 10px no-repeat var(--ytclip-mark); }
    .ytclip-grip.end::before { inset:2px 2px 2px 0; border-radius:0 5px 5px 0; }
    .ytclip-grip:hover::before, .ytclip-grip.on::before { background-color:var(--ytclip-hover); }
    .ytclip-grip:focus-visible::before { outline:2px solid #fff; }
    .ytclip-box { position:absolute; bottom:22px; display:flex; align-items:center; gap:6px; }
    .ytclip-time { display:flex; align-items:center; height:34px; border-radius:10px; background:var(--ytclip-box);
      pointer-events:auto; box-shadow:0 1px 6px rgba(0,0,0,.5); }
    .ytclip-time label { display:flex; flex-direction:column; align-items:center; gap:2px; font-size:9px; color:#bbb; cursor:text; }
    .ytclip-clip input { all:unset; width:62px; text-align:center; font:600 13px/16px Consolas, "Roboto Mono", monospace; color:var(--ytclip-time); cursor:text; }
    .ytclip-clip input:focus { background:rgba(255,255,255,.16); border-radius:3px; }
    .ytclip-clip button { all:unset; pointer-events:auto; cursor:pointer; text-align:center; }
    .ytclip-time button { width:22px; height:34px; font-size:16px; line-height:34px; border-radius:8px; }
    .ytclip-time button:hover { background:rgba(255,255,255,.16); }
    .ytclip-clip .ytclip-go { height:34px; padding:0 14px; border-radius:10px; background:var(--ytclip-go); font:600 13px/34px Roboto, Arial, sans-serif;
      white-space:nowrap; box-shadow:0 1px 6px rgba(0,0,0,.5); }
    .ytclip-clip .ytclip-go:hover { filter:brightness(1.12); }
    .ytclip-clip button:focus-visible { outline:2px solid #fff; }
    .ytclip-clip.narrow .ytclip-box.end { flex-direction:column-reverse; align-items:flex-end; }
    .ytclip-clip .hide { display:none; }
    .ytclip-toast { position:absolute; top:10%; left:50%; direction:ltr; transform:translateX(-50%); z-index:71; max-width:80%;
      background:rgba(0,0,0,.8); color:#fff; padding:8px 14px; border-radius:8px; text-align:center;
      font:600 15px Roboto, Arial, sans-serif; pointer-events:none; transition:opacity .3s; }
    #ytclip-band { position:absolute; top:0; bottom:0; background:color-mix(in srgb, var(--ytclip-mark) 60%, transparent); pointer-events:none; z-index:40;
      border:solid var(--ytclip-mark); border-width:0 2px; }`;
  (document.head || document.documentElement).appendChild(style);

  const SCISSORS = `<svg viewBox="0 0 36 36" aria-hidden="true">
    <circle cx="11.5" cy="12.5" r="3.4" fill="none" stroke="#fff" stroke-width="2"/>
    <circle cx="11.5" cy="23.5" r="3.4" fill="none" stroke="#fff" stroke-width="2"/>
    <path class="blade" d="M14.3 14.6 L26.5 23.2 M14.3 21.4 L26.5 12.8" stroke="#fff" stroke-width="2" stroke-linecap="round"/>
  </svg>`;

  // ---- the scissors button -----------------------------------------------------------------

  function ensureButton() {
    const p = getPlayer();
    if (!p || !st.vid) return;
    if (p.querySelector(".ytclip-btn, .ytclip-float")) { markButton(p); return; }
    const right = !isShorts() && p.querySelector(".ytp-right-controls");
    const b = document.createElement("button");
    b.type = "button";
    b.title = "ClipCut";
    b.setAttribute("aria-label", "ClipCut");
    b.innerHTML = SCISSORS;
    if (right) {
      b.className = "ytp-button ytclip-btn";
      right.insertBefore(b, right.firstChild);
    } else {
      b.className = "ytclip-float";      // fallback when YouTube's control bar isn't there (e.g. Shorts)
      p.appendChild(b);
    }
    b.addEventListener("click", (e) => { e.stopPropagation(); e.preventDefault(); toggleClip(); });
    markButton(p);
  }

  function markButton(p) {
    const b = p && p.querySelector(".ytclip-btn, .ytclip-float");
    if (b) b.classList.toggle("has-marks", st.start != null || st.end != null);
  }

  async function toggleClip() {
    if (st.open) {
      if (!st.chosen.start && !st.chosen.end) clearMarks();   // opened and closed without choosing anything
      else { st.open = false; changed(); }
      return;
    }
    if (st.start == null && st.end == null) {
      const r = await mark("start", true);
      if (!r.ok) toast(r.error);
      return;
    }
    openClip();
  }

  // Shows both marks. One that isn't there yet gets a place, which the user can change.
  function openClip() {
    if (st.start == null && st.end == null) return;
    if (st.start == null) st.start = 0;
    if (st.end == null) placeEnd();
    st.open = true;
    changed();
  }

  // ---- the draggable marks ---------------------------------------------------
  let ui = null;     // { root, start, end, go, ... } while it's on the page
  let drag = null;   // { which, dx, playing }

  function buildClip() {
    const root = document.createElement("div");
    root.className = "ytclip-clip";
    const box = (which, name) => `
      <div class="ytclip-box ${which}"><div class="ytclip-time">
        <button type="button" data-by="-1" title="1 second earlier" aria-label="${name} 1 second earlier">−</button>
        <label>${name}<input type="text" spellcheck="false" autocomplete="off" title="Click the minutes or seconds to change them, or type a time such as 1:23.5"></label>
        <button type="button" data-by="1" title="1 second later" aria-label="${name} 1 second later">+</button>
      </div>${which === "end" ? `<button type="button" class="ytclip-go">Download</button>` : ""}</div>`;
    root.innerHTML = `<div class="ytclip-track"><i></i></div>
      <div class="ytclip-grip start" role="slider" tabindex="0" aria-label="Clip start"></div>
      <div class="ytclip-grip end" role="slider" tabindex="0" aria-label="Clip end"></div>
      ${box("start", "Start")}${box("end", "End")}`;
    ui = { root, fill: root.querySelector("i"), go: root.querySelector(".ytclip-go") };
    for (const which of ["start", "end"]) {
      const grip = root.querySelector(".ytclip-grip." + which), b = root.querySelector(".ytclip-box." + which);
      const input = b.querySelector("input");
      ui[which] = { grip, box: b, input };
      grip.addEventListener("pointerdown", (e) => startDrag(e, which));
      grip.addEventListener("pointermove", moveDrag);
      grip.addEventListener("pointerup", endDrag);
      grip.addEventListener("pointercancel", endDrag);
      grip.addEventListener("keydown", (e) => {
        const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
        if (by) { e.preventDefault(); nudge(which, by); jump(which); }
      });
      b.querySelectorAll("[data-by]").forEach((x) => x.addEventListener("click", () => { nudge(which, +x.dataset.by); jump(which); }));
      timeField(input, () => typed(which, input));
    }
    ui.go.addEventListener("click", openDropdown);
    // YouTube must not see these: it would pause the video, seek, or take the keys as shortcuts
    for (const type of ["click", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "touchend", "contextmenu",
                        "keydown", "keyup", "keypress"]) {
      root.addEventListener(type, (e) => {
        e.stopPropagation();
        if (type === "mousedown" && e.target.tagName !== "INPUT") {   // no lasting focus from a mouse click
          e.preventDefault();
          if (root.contains(document.activeElement)) document.activeElement.blur();
        }
      });
    }
  }

  // Sets a mark to a typed time. Returns what's wrong with it, or null.
  function setTime(which, pos) {
    if (pos == null) return "Type a time like 1:23";
    if (pos > lastPos()) return "The video is only " + fmt(lastPos()) + " long";
    if (pos > liveEdge()) return "The stream hasn't got that far yet";
    if (which === "end" && pos <= (st.start || 0)) return "End must be after the start";
    if (which === "start") setStart(pos); else setEnd(pos);
    jump(which);
    return null;
  }

  function typed(which, input) {
    if (!st.open || st[which] == null || input.value === fmt(st[which])) return;
    const problem = setTime(which, parseTime(input.value));
    if (problem) toast(problem);
    input.value = fmt(st[which]);
  }

  function startDrag(e, which) {
    if (e.button !== 0 || adShowing()) return;
    const v = getVideo();
    drag = { which, dx: e.clientX - xOf(st[which]), playing: !!v && !v.paused };
    if (v) v.pause();
    st.previewEnd = null;
    e.target.setPointerCapture(e.pointerId);
    e.target.classList.add("on");
    ui.root.classList.add("drag");
  }

  // progress bar position on the screen <-> position in the video
  function xOf(pos) {
    const r = range(), b = ui.root.getBoundingClientRect();
    return r ? b.left + Math.min(1, Math.max(0, (mediaTime(pos) - r.lo) / (r.hi - r.lo))) * b.width : b.left;
  }
  function posAt(x) {
    const r = range(), b = ui.root.getBoundingClientRect();
    const t = r.lo + Math.min(1, Math.max(0, (x - b.left) / b.width)) * (r.hi - r.lo);
    return st.live === "now" ? t + st.offset : t;
  }

  let seekTimer = null;
  function follow() {   // not while the last jump is still loading: many jumps at once can leave a live stream stuck
    const v = getVideo();
    if (v && !v.seeking) jump(drag.which);
  }
  function moveDrag(e) {
    if (!drag || !range() || st[drag.which] == null) return;
    const pos = posAt(e.clientX - drag.dx);
    if (Math.abs(pos - st[drag.which]) < 0.01) return;
    if (drag.which === "start") setStart(st.chosen.end ? Math.min(pos, st.end - 1) : pos);
    else setEnd(Math.max(pos, st.start + 1));
    if (!seekTimer) seekTimer = setTimeout(() => { seekTimer = null; if (drag) follow(); }, 120);   // show that moment
  }

  function endDrag(e) {
    if (!drag) return;
    const d = drag, v = getVideo();
    drag = null;
    e.target.classList.remove("on");
    ui.root.classList.remove("drag");
    if (st[d.which] == null) return;
    jump(d.which);
    if (d.which === "start" && d.playing && v) v.play().catch(() => {});   // after the end mark there is nothing to watch
  }

  // puts everything in its place; called on every change and twice a second
  function drawClip() {
    const p = getPlayer(), r = range();
    if (!st.open || !p || !r || st.start == null || st.end == null) {
      if (ui) { const old = ui.root; ui = drag = null; old.remove(); }
      return;
    }
    if (!ui) buildClip();
    const { root } = ui;
    if (root.parentElement !== p) p.appendChild(root);
    const pb = p.getBoundingClientRect();
    const bar = !isShorts() && p.querySelector(".ytp-progress-bar");
    const bb = bar && bar.getBoundingClientRect();
    const own = !bb || !bb.width;            // no YouTube progress bar here (Shorts, mobile): draw a line
    root.classList.toggle("own", own);
    const width = own ? pb.width - 32 : bb.width;
    root.style.left = (own ? 16 : bb.left - pb.left) + "px";
    root.style.width = width + "px";
    root.style.top = (own ? pb.height - 80 : bb.top - pb.top + bb.height / 2) + "px";
    root.classList.toggle("narrow", width < 400);

    const left = root.getBoundingClientRect().left;
    const a = xOf(st.start) - left, b = xOf(st.end) - left;
    ui.fill.style.left = a + "px";
    ui.fill.style.width = Math.max(0, b - a) + "px";
    ui.start.grip.style.left = (a - 14) + "px";       // the grips sit outside the clip, so they never cover each other
    ui.end.grip.style.left = b + "px";
    for (const which of ["start", "end"]) {
      const { grip, input } = ui[which], text = fmt(st[which]);
      if (document.activeElement !== input) input.value = text;
      input.style.width = Math.max(62, text.length * 8) + "px";   // room for hours
      grip.setAttribute("aria-valuetext", text);
      grip.setAttribute("aria-valuemin", 0);
      grip.setAttribute("aria-valuemax", Math.round(r.hi));
      grip.setAttribute("aria-valuenow", Math.round(st[which]));
    }
    ui.go.classList.toggle("hide", !st.chosen.end);
    ui.go.title = "Choose video or audio and the resolution, then download";

    // each time box above its mark, moved aside where it would cover the other or leave the bar
    const sw = ui.start.box.offsetWidth, ew = ui.end.box.offsetWidth, gap = 6;
    const half = ui.end.box.firstElementChild.offsetWidth / 2;
    let s = a - sw / 2, e = b - half;
    const over = s + sw + gap - e;
    if (over > 0) { s -= over / 2; e += over / 2; }
    if (s < 0) { s = 0; e = Math.max(e, sw + gap); }
    if (e + ew > width) { e = width - ew; s = Math.min(s, e - sw - gap); }
    ui.start.box.style.left = Math.max(0, s) + "px";
    ui.end.box.style.left = Math.max(0, e) + "px";
  }

  async function openDropdown() {
    // the toolbar, where the drop-down belongs, is hidden in full screen
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
      await new Promise((r) => setTimeout(r, 400));
    }
    const r = await send({ type: "open_dropdown" });
    if (!r.ok) toast(r.error || "Click the ClipCut icon in the toolbar to download");
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && ui && ui.root.contains(document.activeElement) && document.activeElement.tagName !== "INPUT") toggleClip();
  }, true);
  window.addEventListener("resize", () => drawClip());

  // ---- marks -----------------------------------------------------------------
  function toast(text) {
    const p = getPlayer();
    if (!p || !text) return;
    let t = p.querySelector(".ytclip-toast");
    if (!t) { t = document.createElement("div"); t.className = "ytclip-toast"; p.appendChild(t); }
    t.textContent = text;
    t.style.opacity = "1";
    clearTimeout(t._h);
    t._h = setTimeout(() => { t.style.opacity = "0"; }, text.length > 40 ? 3500 : 1500);
  }

  function setStart(pos) {
    st.start = Math.max(0, Math.min(pos, lastPos() - 0.5));
    st.chosen.start = true;
    if (!st.chosen.end || st.end <= st.start) placeEnd();
    st.open = true;
    changed();
  }
  function setEnd(pos) {
    if (st.start == null) st.start = 0;
    st.end = Math.min(pos, lastPos());
    st.chosen.end = true;
    st.open = true;
    changed();
  }
  function placeEnd() {
    st.end = Math.min(st.start + CLIP, lastPos());
    st.chosen.end = false;
  }

  // Marks where the video is now. first: the scissors were clicked, so it's only a place to begin.
  async function mark(which, first) {
    if (!st.vid) return { ok: false, error: "Open a YouTube video first." };
    const v = getVideo(), vid = st.vid;
    if (adShowing()) { toast("Wait for the ad to finish"); return { ok: false, error: "Wait for the ad to finish." }; }
    const i = isShorts() ? null : await askPage();
    if (vid !== st.vid) return { ok: false, error: "The video changed. Try again." };
    let r = null;
    if (i && !i.error && (!i.videoId || i.videoId === st.vid)) {
      if (i.ad) { toast("Wait for the ad to finish"); return { ok: false, error: "Wait for the ad to finish." }; }
      r = streamPosition(i);
      const live = i.isLiveNow || i.isLive ? "now" : (i.isLiveContent ? "replay" : null);
      if (live !== st.live) { st.live = live; st.start = st.end = null; st.chosen = { start: false, end: false }; st.zero = {}; }
      if (live === "now" && i.current != null) {
        readBar(i);
        st.offset = r.pos - i.current;
        const t = broadcastTime(i);
        if (t) st.zero[which] = t - r.pos;
      }
    }
    if (!r || r.pos == null) r = { pos: v ? v.currentTime : null, method: "element" };
    if (r.pos == null) return { ok: false, error: "No video found." };
    const now = r.pos;
    if (which === "end" && st.start != null && now <= st.start) { toast("End must be after the start"); return { ok: false, error: "End must be after the start." }; }
    st.diag[which] = { pos: now, method: r.method, player: i };
    if (first) {   // near the end of the video, begin with its last part
      st.start = Math.max(0, Math.min(now, Math.min(lastPos(), liveEdge()) - CLIP));
      openClip();
    } else if (which === "start") {
      setStart(now);
      toast("Start " + fmt(now));
    } else {
      setEnd(now);
      toast("End " + fmt(now));
    }
    return { ok: true };
  }

  function nudge(which, delta) {
    if (st[which] == null) return;
    const v = Math.max(0, st[which] + delta);
    if (which === "start" && st.chosen.end && v >= st.end) return;
    if (which === "end" && v <= st.start) return;
    if (which === "start") setStart(v); else setEnd(v);
  }

  function jump(which, again) {
    const v = getVideo();
    if (!v || st[which] == null || adShowing()) return;
    if (st.live === "now") {
      const vid = st.vid, pos = st[which];
      v.addEventListener("seeked", () => {
        measure(which, vid);
        setTimeout(() => {   // a paused live stream sometimes stops short of the place: go there once more
          if (!again && !drag && v.paused && st.vid === vid && st[which] === pos && Math.abs(v.currentTime - mediaTime(pos)) > 0.25 &&
              Math.abs(v.currentTime - mediaTime(pos)) < 15) jump(which, true);
        }, 400);
      }, { once: true });
    }
    v.currentTime = Math.max(0, mediaTime(st[which]));
  }

  function preview() {
    const v = getVideo();
    if (!v || (st.start == null && st.end == null)) return;
    v.currentTime = Math.max(0, mediaTime(st.start || 0));
    st.previewEnd = st.end != null ? mediaTime(st.end) : null;
    if (!v.__ytclipWatch) {
      v.__ytclipWatch = true;
      v.addEventListener("timeupdate", () => {
        if (st.previewEnd != null && v.currentTime >= st.previewEnd) { v.pause(); st.previewEnd = null; }
      });
      v.addEventListener("seeking", () => {   // the user moved away: stop watching for the end
        if (st.previewEnd != null && (v.currentTime < mediaTime(st.start || 0) - 1 || v.currentTime > st.previewEnd)) st.previewEnd = null;
      });
    }
    v.play().catch(() => {});
  }

  function clearMarks() {
    st.start = st.end = null;
    st.chosen = { start: false, end: false };
    st.open = false;
    st.diag = {};
    st.zero = {};
    changed();
  }

  function changed() { markButton(getPlayer()); drawBand(); drawClip(); }

  // yellow band on the progress bar for the marked part
  function drawBand() {
    const p = getPlayer(), r = range();
    const bar = p && p.querySelector(".ytp-progress-bar");
    let band = document.getElementById("ytclip-band");
    if (!bar || !r || (st.start == null && st.end == null) || isShorts() || adShowing()) {
      if (band) band.remove();
      return;
    }
    if (!band || band.parentElement !== bar) {
      if (band) band.remove();
      band = document.createElement("div");
      band.id = "ytclip-band";
      bar.appendChild(band);
    }
    const { lo, hi } = r, span = hi - lo;
    const a = Math.min(Math.max(mediaTime(st.start != null ? st.start : 0), lo), hi);
    const b = Math.min(Math.max(st.end != null ? mediaTime(st.end) : hi, lo), hi);
    band.style.left = ((a - lo) / span * 100) + "%";
    band.style.width = (Math.max(0, b - a) / span * 100) + "%";
  }

  // ---- download --------------------------------------------------------------
  async function download(whole, mode, maxRes = st.max_res) {
    if (!st.vid) return { ok: false, error: "Open a YouTube video first." };
    const live = st.live === "now";
    if (live && whole) return { ok: false, error: NOT_LIVE };
    if (!whole && st.start == null && st.end == null) return { ok: false, error: "Mark a start and/or end first, or download the whole video." };
    if (live && st.end > liveEdge() + 1) return { ok: false, error: "The stream hasn't reached the end mark yet." };
    const at = (which) => {   // when a mark was broadcast
      const zero = st.zero[which] ?? st.zero.start ?? st.zero.end;
      return live && zero != null ? zero + st[which] : null;
    };
    const v = getVideo();
    const duration = v && isFinite(v.duration) && v.duration > 0 ? v.duration : null;
    if (!mode) {   // not given: use the default from Settings
      const h = await send({ type: "hello" });
      mode = (h.info && h.info.settings && h.info.settings.mode) || "video";
    }
    return send({
      type: "download", vid: st.vid, title: title(), mode, duration,
      start: whole ? null : st.start, end: whole ? null : st.end, start_at: at("start"), end_at: at("end"),
      label: (whole ? "whole video" : `${fmt(st.start || 0)} – ${st.end != null ? fmt(st.end) : "end"}`) +
             (mode === "audio" ? ", audio only" : !maxRes ? "" : maxRes === "Best" ? ", best quality" : `, max ${maxRes}`),
      max_res: mode === "audio" ? null : maxRes,
      live: whole ? null : st.live, diag: whole ? null : st.diag,
    });
  }

  function state() {
    return { ok: true, vid: st.vid, title: st.vid ? title() : null, start: st.start, end: st.end, live: st.live,
      mode: st.mode, max_res: st.max_res };
  }

  // ---- events ----------------------------------------------------------------
  document.addEventListener("keydown", (e) => {
    if (!st.vid || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    if (e.code !== "BracketLeft" && e.code !== "BracketRight") return;   // same keys on any keyboard layout
    const el = e.composedPath()[0];
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
    e.preventDefault();
    e.stopPropagation();
    mark(e.code === "BracketLeft" ? "start" : "end");
  }, true);

  // commands from the toolbar drop-down
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (!msg || msg.type !== "cmd") return false;
    (async () => {
      let r = { ok: true }, heights = null;   // heights: null when the page can't tell
      switch (msg.cmd) {
        case "state": {
          const i = st.vid && await askPage();
          if (i && i.videoId === st.vid && i.heights && i.heights.length) heights = i.heights;
          break;
        }
        case "mark": r = await mark(msg.which); break;
        case "nudge": nudge(msg.which, msg.delta); break;
        case "set": {   // a time typed in the drop-down
          if (st.start == null && st.end == null) {   // the first mark also finds out whether this is a live stream
            r = await mark("start", true);
            if (!r.ok) break;
            if (msg.which === "end") st.start = 0;
          }
          const problem = setTime(msg.which, msg.pos);
          if (problem) r = { ok: false, error: problem };
          break;
        }
        case "jump": jump(msg.which); break;
        case "preview": preview(); break;
        case "clear": clearMarks(); break;
        case "choose": st.mode = msg.mode; st.max_res = msg.max_res; break;
        case "download": r = await download(!!msg.whole, msg.mode, msg.max_res); break;
      }
      reply({ ...state(), heights, result: r });
    })();
    return true;
  });

  // YouTube changes pages without reloading, so check twice a second.
  setInterval(() => {
    const id = videoId();
    if (id !== st.vid) {
      st.vid = id;
      st.start = st.end = null;
      st.live = null;
      st.offset = 0;
      st.bar = null;
      st.zero = {};
      st.diag = {};
      st.previewEnd = null;
      st.mode = st.max_res = null;
      st.open = false;
      st.chosen = { start: false, end: false };
    }
    if (id && st.live === "now" && (st.start != null || st.end != null)) {   // the bar moves on with the stream
      askPage().then((i) => { if (i && st.vid === id && st.live === "now") readBar(i); });
    }
    if (id) { ensureButton(); drawBand(); }
    else { const b = document.getElementById("ytclip-band"); if (b) b.remove(); }
    drawClip();
  }, 500);
})();
