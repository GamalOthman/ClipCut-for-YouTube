"""
Helper for the ClipCut for YouTube browser extension.

Edge/Chrome start this program in the background (native messaging) and talk to it
through stdin/stdout: each message is 4 bytes of length followed by JSON.
Requests that need an answer carry an "id"; the answer is {"type": "reply", "id": ...}.
Download progress is sent as "progress" / "status" / "done" messages.

Never print() here: stdout is the channel to the browser. Notes go to helper.log.
"""

import json
import os
import re
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))      # the embeddable Python doesn't add the script folder by itself
import ytclip_engine as E          # noqa: E402
import ytclip_live as L            # noqa: E402

VERSION = "2.0.0"
IS_WINDOWS = os.name == "nt"
UPDATE_EVERY = 7 * 24 * 3600       # check for a new yt-dlp once a week
RETRY_UPDATE = 6 * 3600            # sooner if that failed, for example because the PC was offline

STDIN = sys.stdin.buffer
STDOUT = sys.stdout.buffer
sys.stdout = sys.stderr            # a stray print() must never corrupt the browser channel
if IS_WINDOWS:
    import msvcrt
    msvcrt.setmode(STDIN.fileno(), os.O_BINARY)
    msvcrt.setmode(STDOUT.fileno(), os.O_BINARY)

LOG_FILE = E.HOME_DIR / "helper.log"
out_lock = threading.Lock()


def log(text):
    if getattr(threading.current_thread(), "private", False):
        return                     # a download from a private window: its link and title stay out of the log
    try:
        LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
        if LOG_FILE.exists() and LOG_FILE.stat().st_size > 1_000_000:
            LOG_FILE.write_text("", encoding="utf-8")
        with LOG_FILE.open("a", encoding="utf-8") as f:
            f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + text + "\n")
    except OSError:
        pass


def send(msg):
    data = json.dumps(msg, ensure_ascii=False).encode("utf-8")
    with out_lock:
        STDOUT.write(struct.pack("<I", len(data)))
        STDOUT.write(data)
        STDOUT.flush()


def reply(req, **fields):
    send({"type": "reply", "id": req.get("id"), "ok": fields.pop("ok", True), **fields})


def read_message():
    head = STDIN.read(4)
    if len(head) < 4:
        return None
    (n,) = struct.unpack("<I", head)
    return json.loads(STDIN.read(n).decode("utf-8"))


def run_quiet(cmd, timeout=120):
    """Run a short command, return (exit code, output text)."""
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=timeout, creationflags=E.NO_WINDOW)
        return p.returncode, (p.stdout + p.stderr).strip()
    except (OSError, subprocess.SubprocessError) as e:
        return 1, str(e)


E.use_tools()


# ---- tools and updates ------------------------------------------------------------------
tools_lock = threading.Lock()
count_lock = threading.Lock()
ytdlp_version = {"value": None}
updating = {"count": 0}            # updates running or about to run


def tools_found():
    return {name: bool(E.tool(name)) for name in ("yt-dlp", "ffmpeg", "deno")}


def read_version():
    yt = E.tool("yt-dlp")
    if yt:
        rc, out = run_quiet([yt, "--version"], 60)
        ytdlp_version["value"] = out.splitlines()[-1] if rc == 0 and out else None


def update_ytdlp():
    """Update the yt-dlp in use (pip or yt-dlp -U, as Setup decided), and Deno if Setup downloaded it.
    Returns (ok, message)."""
    cmd = E.ytdlp_update_cmd()
    if not cmd:
        return False, "Don't know how to update yt-dlp here. Run ClipCut Setup again."
    with tools_lock:
        rc, out = run_quiet(cmd, 600)
        log("yt-dlp -U: " + out.replace("\n", " | "))
        deno_cmd = E.deno_update_cmd()
        if deno_cmd:                   # a failure here is only logged: the current Deno keeps working
            deno_out = run_quiet(deno_cmd, 300)[1]
            log("deno upgrade: " + deno_out.replace("\n", " | "))
        E.save_state(last_update=time.time() - (0 if rc == 0 else UPDATE_EVERY - RETRY_UPDATE))
        read_version()
    last = out.splitlines()[-1] if out else ""
    return rc == 0, last or ("Updated." if rc == 0 else "Update failed.")


LATEST_URL = "https://api.github.com/repos/GamalOthman/ClipCut-for-YouTube/releases/latest"


def check_new_version():
    """Ask GitHub for the newest ClipCut version. The extension shows a notice; nothing is installed."""
    try:
        req = urllib.request.Request(LATEST_URL, headers={"User-Agent": "ClipCut"})
        with urllib.request.urlopen(req, timeout=15) as r:
            tag = str(json.load(r).get("tag_name") or "")
        if re.fullmatch(r"v\d+\.\d+\.\d+", tag):
            E.save_state(latest=tag[1:])
    except (OSError, ValueError, AttributeError) as e:
        log(f"Couldn't check for a new ClipCut: {e!r}")


def start_update(then=None):
    """Update in the background. Counted before the thread starts, so a download that arrives
    right after always sees it and waits."""
    with count_lock:
        updating["count"] += 1

    def work():
        try:
            result = update_ytdlp()
        finally:
            with count_lock:
                updating["count"] -= 1
        check_new_version()            # after the count, so a waiting download doesn't wait for this
        if then:
            then(*result)
    threading.Thread(target=work, daemon=True).start()


def maybe_auto_update():
    st = E.load_state()
    if updating["count"] or job.busy() or not E.ytdlp_update_cmd():
        return
    if time.time() - st.get("last_update", 0) > UPDATE_EVERY:
        start_update()


# ---- one download at a time -------------------------------------------------------------
class Job:
    def __init__(self):
        self.proc = None
        self.thread = None
        self.cancelled = False

    def busy(self):
        return self.thread is not None and self.thread.is_alive()

    def cancel(self):
        self.cancelled = True
        p = self.proc
        if p and p.poll() is None:
            if IS_WINDOWS:   # also stops the ffmpeg that yt-dlp started
                subprocess.run(["taskkill", "/PID", str(p.pid), "/T", "/F"],
                               capture_output=True, creationflags=E.NO_WINDOW)
            else:
                p.terminate()


job = Job()


def run(cmd, stage, total):
    """Run a command, forward progress, return (exit code, best hint, last error line)."""
    if job.cancelled:
        return 1, None, None
    log("> " + subprocess.list2cmdline(cmd))
    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")
    job.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                stdin=subprocess.DEVNULL, text=True, encoding="utf-8",
                                errors="replace", env=env, creationflags=E.NO_WINDOW)
    if job.cancelled:                  # cancelled while the program was starting
        job.cancel()
    hint, last_err, last_sent, slow = None, None, 0.0, False
    meter = E.SpeedMeter()
    send({"type": "progress", "pct": None, "stage": stage})
    for raw in job.proc.stdout:
        line = raw.strip()
        if not line:
            continue
        prog = E.read_progress(line, total)
        if prog:
            pct, detail = prog
            now = time.monotonic()
            size = E.ffmpeg_bytes(line) if line.startswith(("frame=", "size=")) else None
            if size is not None:
                speed = meter.detail(now, size, pct)
                detail = ", ".join(x for x in (detail, speed) if x)
            if now - last_sent > 0.4 or (pct or 0) >= 100:
                if slow:
                    detail = (detail + " – " if detail else "") + E.SLOW_NOTE
                send({"type": "progress", "pct": pct, "stage": stage, "detail": detail})
                last_sent = now
            if E.is_summary(line):
                log(line)
            continue
        if line.startswith(("frame=", "size=")):
            continue
        log(line)
        if line.startswith("ERROR"):
            last_err = line
        if "challenge solving failed" in line.lower():
            slow = True
        h = E.hint_for(line)
        if h and (h != E.RELOAD_HINT or not hint):
            hint = h
    return job.proc.wait(), hint, last_err


def wait_for_update():
    if updating["count"] and not job.cancelled:
        send({"type": "status", "text": "Updating yt-dlp first. Your download starts right after."})
        while updating["count"] and not job.cancelled:
            time.sleep(0.2)


COOKIE_PREFIX = "ytclip_ck_"


def remove_old_cookies():
    """Delete cookie files left behind if the helper was stopped suddenly. A file that another
    browser's helper is using stays: it holds it open, and Windows refuses to delete open files."""
    for p in Path(tempfile.gettempdir()).glob(COOKIE_PREFIX + "*.txt"):
        try:
            p.unlink()
        except OSError:
            pass


def ask_ytdlp(cmd):
    """Run yt-dlp for its answer; returns (what it printed, best hint, last error line)."""
    if job.cancelled:
        raise L.Stopped
    log("> " + subprocess.list2cmdline(cmd))
    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")
    job.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL,
                                text=True, encoding="utf-8", errors="replace", env=env, creationflags=E.NO_WINDOW)
    if job.cancelled:
        job.cancel()
    out, err = job.proc.communicate()
    if job.cancelled:
        raise L.Stopped
    hint = last_err = None
    for line in filter(None, map(str.strip, err.splitlines())):
        log(line)
        hint = E.hint_for(line) or hint
        if line.startswith("ERROR"):
            last_err = line
    return out, hint, last_err


def download_live(ytdlp, ffmpeg, s, url, start, end, msg, work, path_file, cookies):
    """A clip from a stream that is still running. Returns what run() returns, or None if the
    stream has ended and works like any other video now."""
    stage = "Finding that part of the stream"
    send({"type": "progress", "pct": None, "stage": stage})

    def look_up():
        first_problem = None
        # signed in, YouTube sometimes gives no usable formats for a running stream
        for file in ([cookies, None] if cookies else [None]):
            out, hint, last_err = ask_ytdlp(L.info_command(ytdlp, E.format_args(s), url, file))
            found = L.parse_info(out)
            if found and (L.pieces_formats(found[1]) or found[1].get("live_status") != "is_live"):
                return found
            if not first_problem:
                first_problem = hint or (last_err or "").replace("ERROR: ", "") or L.NO_FORMATS
        raise L.LiveError(first_problem)

    try:
        name, about = look_up()
        formats = L.pieces_formats(about)
        if not formats:
            return None
        # When the marks were broadcast. The extension measures it; otherwise count from the stream's start.
        begin = about.get("release_timestamp")
        moments = [msg.get("start_at") or (begin and begin + start), msg.get("end_at") or (begin and begin + end)]
        if not all(moments) or moments[1] <= moments[0]:
            raise L.LiveError("The marks don't fit this stream. Reload the YouTube page and mark the clip again.")
        stream = L.Stream(formats, lambda: L.pieces_formats(look_up()[1]), lambda: job.cancelled, log)
        first, last, skip = L.choose_pieces(stream, *map(float, moments))
        log(f"live: formats {'+'.join(str(f.get('format_id')) for f in formats)}, pieces {first}-{last} of {stream.head}, "
            f"{stream.length:g} s each, starting {skip:.2f} s into the first")

        began, sent = time.monotonic(), [0.0]

        def progress(done, total, size):
            now = time.monotonic()
            if now - sent[0] > 0.4 or done == total:
                sent[0] = now
                speed = size / max(now - began, 0.1) / 1024 ** 2
                send({"type": "progress", "pct": done / total * 100, "stage": "Downloading", "detail": f"at {speed:.2f}MiB/s"})
        parts = [work / f"part{i}.{f.get('ext') or 'mp4'}" for i, f in enumerate(formats)]
        stream.save(first, last, parts, progress)

        length = moments[1] - moments[0]
        ext = s["audio_format"] if s["mode"] == "audio" else s["container"]
        target = work / f"{name}{E.clip_tag(start, end)}.{ext}"
        result = run(L.cut_command(ffmpeg, s, formats, parts, [E.probe(p, "start_time") for p in parts], skip, length, target),
                     "Cutting", length)
        if result[0] == 0:
            path_file.write_text(str(target), encoding="utf-8")
        for p in parts:
            p.unlink(missing_ok=True)
        return result
    except L.Stopped:
        return 1, None, None
    except L.LiveError as e:
        return 1, str(e), None


def download(msg):
    result, final, message = "error", None, None
    cookies = cookies_open = work = None
    try:
        wait_for_update()
        s = E.load_settings()
        if msg.get("mode") in ("video", "audio"):
            s["mode"] = msg["mode"]
        if msg.get("max_res") in E.RESOLUTIONS:      # chosen for this download; otherwise the one from Settings
            s["max_res"] = msg["max_res"]
        url = str(msg.get("url") or "")
        start, end = msg.get("start"), msg.get("end")
        start = float(start) if start is not None else None
        end = float(end) if end is not None else None
        live_now = msg.get("live") == "now"
        if msg.get("diag"):
            log("marks: " + json.dumps(msg["diag"], ensure_ascii=False))
        ytdlp, ffmpeg = E.tool("yt-dlp"), E.tool("ffmpeg")
        if not url.startswith("https://www.youtube.com/watch?v="):
            raise RuntimeError("Not a YouTube video link.")
        if not ytdlp or not ffmpeg:
            missing = " and ".join(n for n, p in (("yt-dlp", ytdlp), ("ffmpeg", ffmpeg)) if not p)
            raise RuntimeError(f"{missing} is missing. Run ClipCut Setup again.")
        if start is not None and end is not None and end <= start:
            raise RuntimeError("End must be after the start.")
        if live_now and end is None:
            raise RuntimeError("This stream is still live. Mark an end too, or wait until the stream ends.")
        Path(s["dest"]).mkdir(parents=True, exist_ok=True)
        E.remove_old_work_dirs(s["dest"])
        work = E.make_work_dir(s["dest"])

        duration = msg.get("duration")
        duration = float(duration) if duration else None
        if start is None and end is None:
            part_len = None                      # whole video: yt-dlp reports its own percentage
        else:
            stop = end if end is not None else duration
            part_len = (stop - (start or 0.0)) if stop else None

        # this browser's YouTube cookies, sent by the extension; kept open, see remove_old_cookies
        if (msg.get("cookies") or "").count("\n") > 1:
            fd, cookies = tempfile.mkstemp(prefix=COOKIE_PREFIX, suffix=".txt")
            cookies_open = os.fdopen(fd, "w", encoding="utf-8", newline="\n")
            cookies_open.write(msg["cookies"])
            cookies_open.flush()

        path_file = work / "path.txt"
        live_clip = live_now and download_live(ytdlp, ffmpeg, s, url, start or 0.0, end, msg, work, path_file, cookies)
        if live_clip:
            rc, hint, last_err = live_clip
        else:
            rc, hint, last_err = run(E.build_command(ytdlp, s, url, start, end, work, str(path_file), cookies),
                                     "Downloading", part_len)
        if job.cancelled:
            result = "cancelled"
        elif rc == 0:
            saved = path_file.read_text(encoding="utf-8", errors="replace") if path_file.exists() else ""
            lines = [l.strip() for l in saved.splitlines() if l.strip()]
            if not lines:
                raise RuntimeError(hint or "The download finished, but no file was saved.")
            final = Path(lines[-1])
            result = "ok"
        else:
            message = hint or (last_err or "Download failed.").replace("ERROR: ", "")

        if result == "ok" and s["mode"] == "video" and s["compress"]:
            tmp = final.with_name(final.stem + ".smaller" + final.suffix)
            crf = E.COMPRESS_LEVELS[s["compress_level"]]
            rc, _, last_err = run(E.compress_command(ffmpeg, final, tmp, crf),
                                  "Making the file smaller", E.probe(final, "duration"))
            if rc == 0 and not job.cancelled:
                if tmp.stat().st_size < final.stat().st_size:
                    os.replace(tmp, final)
                else:                  # it was already well compressed
                    log("Making it smaller didn't help, so the original is kept.")
                    tmp.unlink()
            else:
                try:
                    tmp.unlink()
                except OSError:
                    pass
                result = "cancelled" if job.cancelled else "error"
                message = None if job.cancelled else "Downloaded, but making it smaller failed."
        if final:
            try:
                final = E.move_to_free_name(final, s["dest"])
            except OSError as e:       # keep the finished clip where it is
                log(f"Couldn't move the clip out of its work folder: {e!r}")
                work = None
    except Exception as e:  # report anything unexpected to the panel
        log(f"Error: {e!r}")
        message = str(e)
        result = "cancelled" if job.cancelled else "error"
    finally:
        if cookies:
            try:
                if cookies_open:
                    cookies_open.close()
                os.remove(cookies)
            except OSError as e:
                log(f"Couldn't delete the cookie file: {e!r}")
        if work:
            E.remove_work_dir(work)
        job.proc = None
        log(f"done: {result} {final or message or ''}")
        send({"type": "done", "result": result, "file": str(final) if final else None,
              "message": None if result == "ok" else message})


# ---- other requests -----------------------------------------------------------------------
def open_location(path):
    dest = Path(E.load_settings()["dest"])
    p = Path(path) if path else None
    if IS_WINDOWS:
        if p and p.exists():
            subprocess.Popen(f'explorer /select,"{p}"')
        else:
            dest.mkdir(parents=True, exist_ok=True)
            os.startfile(dest)
    else:
        subprocess.Popen(["xdg-open", str(p.parent if p and p.exists() else dest)])


def choose_folder(current):
    """Windows folder dialog through PowerShell; returns the chosen path or None."""
    if not IS_WINDOWS:
        return None
    start = (current or "").replace("'", "''")
    script = (
        "Add-Type -AssemblyName System.Windows.Forms;"
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8;"
        "$d=New-Object System.Windows.Forms.FolderBrowserDialog;"
        "$d.Description='Choose where clips are saved';$d.ShowNewFolderButton=$true;"
        f"$d.SelectedPath='{start}';"
        "$o=New-Object System.Windows.Forms.Form -Property @{TopMost=$true};"
        "if($d.ShowDialog($o) -eq 'OK'){$d.SelectedPath}"
    )
    rc, out = run_quiet(["powershell", "-NoProfile", "-STA", "-Command", script], 900)
    path = out.strip().splitlines()[-1].strip() if rc == 0 and out.strip() else ""
    return path if path and Path(path).is_dir() else None


def info_fields():
    s = E.load_settings()
    return {
        "version": VERSION, "busy": job.busy(), "updating": bool(updating["count"]),
        "tools": tools_found(), "ytdlp_version": ytdlp_version["value"],
        "tool_paths": {n: E.tool(n) for n in ("yt-dlp", "ffmpeg", "deno")},
        "latest": E.load_state().get("latest"),
        "settings": s, "resolutions": E.RESOLUTIONS, "dest_name": Path(s["dest"]).name,
    }


def handle(msg):
    kind = msg.get("type")
    if kind == "ping":
        reply(msg, **info_fields())
        maybe_auto_update()
    elif kind == "get_settings":
        reply(msg, choices=E.CHOICES, **info_fields())
    elif kind == "set_settings":
        E.save_settings(msg.get("settings") or {})
        reply(msg, **info_fields())
    elif kind == "choose_folder":
        def pick():
            path = choose_folder(E.load_settings()["dest"])
            if path:
                E.save_settings({"dest": path})
            reply(msg, chosen=path, **info_fields())
        threading.Thread(target=pick, daemon=True).start()
    elif kind == "update_tools":
        if job.busy():
            reply(msg, ok=False, message="Wait for the download to finish first.")
        else:
            start_update(lambda ok, text: reply(msg, ok=ok, message=text, **info_fields()))
    elif kind == "download":
        if job.busy():
            send({"type": "done", "result": "error", "message": "A download is already running."})
        else:
            job.cancelled = False
            job.thread = threading.Thread(target=download, args=(msg,), daemon=True)
            job.thread.private = bool(msg.get("private"))
            if job.thread.private:
                log("download from a private window (not logged)")
            job.thread.start()
    elif kind == "cancel":
        job.cancel()
    elif kind == "open":
        open_location(msg.get("path"))


def main():
    log(f"helper {VERSION} started (Python {sys.version.split()[0]}, tools in {E.BIN_DIR})")
    remove_old_cookies()
    threading.Thread(target=read_version, daemon=True).start()
    while True:
        try:
            msg = read_message()
        except (OSError, ValueError) as e:
            log(f"bad message: {e!r}")
            break
        if msg is None:          # browser closed the connection
            break
        try:
            handle(msg)
        except Exception as e:
            log(f"Error handling {msg.get('type')}: {e!r}")
            if msg.get("id") is not None:
                reply(msg, ok=False, message=str(e))
    job.cancel()
    if job.thread:
        job.thread.join(10)      # let it delete the cookie file and the unfinished download
    log("helper stopped")
    os._exit(0)


if __name__ == "__main__":
    main()
