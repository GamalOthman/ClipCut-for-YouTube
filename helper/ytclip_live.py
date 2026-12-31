"""
Clips from a stream that is still running.

yt-dlp can't cut a middle part out of a running stream. YouTube, however, serves such a stream as
numbered pieces of a few seconds (&sq=0, 1, 2...), and each piece says when it was broadcast.
So: yt-dlp finds the formats and their links, and this file finds the pieces between two moments,
downloads only those, and gives ffmpeg what to cut. How long the stream has been running doesn't matter.
"""

import json
import re
import time
import urllib.error
import urllib.request
from collections import deque
from concurrent.futures import ThreadPoolExecutor

AT_ONCE = 8                 # pieces downloaded at the same time
TRIES = 5
MAX_REFRESH = 3             # new links from yt-dlp in one download
HEAD_BYTES = 4096           # a piece's description is at its very beginning
FIELD_RE = re.compile(rb"(Sequence-Number|Ingestion-Walltime-Us|Target-Duration-Us): (\d+)")

GONE = ("YouTube no longer keeps that part of the running stream. "
        "After the stream ends, press Retry in the History.")
NO_FORMATS = ("YouTube doesn't offer clips of this stream while it is live. "
              "After it ends, press Retry in the History.")


class LiveError(Exception):
    """Its text is shown to the user."""


class Stopped(Exception):
    """The user cancelled."""


class Missing(Exception):
    """YouTube doesn't have this piece."""


class Expired(Exception):
    """YouTube refuses the link; a new one is needed."""


# ---- what yt-dlp says about the stream ----------------------------------------------------
def info_command(ytdlp, formats, url, cookies_file=None):
    """Prints two lines: the title made safe for a file name, and everything about the stream as JSON."""
    cmd = [ytdlp, "--ignore-config", "--no-plugin-dirs", "--no-playlist", "--live-from-start"]
    if cookies_file:
        cmd += ["--cookies", cookies_file]
    return cmd + formats + ["-o", "%(fulltitle).135B", "-O", "filename", "-O", "%()j", url]


def parse_info(out):
    """That output -> (name, info), or None if it isn't complete."""
    lines = [x for x in out.splitlines() if x.strip()]
    try:
        info = json.loads(lines[-1])
        return (lines[-2].strip(), info) if isinstance(info, dict) else None
    except (IndexError, ValueError):
        return None


def pieces_formats(info):
    """The chosen formats if they come in numbered pieces, else []."""
    chosen = info.get("requested_formats") or [info]
    return chosen if all(f.get("target_duration") and f.get("url") for f in chosen) else []


def has(fmt, kind):
    """kind: "vcodec" or "acodec"."""
    return (fmt.get(kind) or "none") != "none"


# ---- pieces -------------------------------------------------------------------------------
class Stream:
    """formats: yt-dlp's chosen formats. refresh() returns them again with new links.
    stopped() tells whether the user cancelled."""

    def __init__(self, formats, refresh, stopped, log=lambda text: None):
        self.formats = formats
        self.refresh, self.stopped, self.log = refresh, stopped, log
        self.refreshed = 0
        self.guide = min(formats, key=lambda f: (has(f, "vcodec"), f.get("tbr") or 0))   # the smallest pieces
        self.length = float(self.guide["target_duration"])
        self.seen = {}                 # piece number -> when it was broadcast
        self.head = None

    def open(self, fmt, number=None, method="GET"):
        url = fmt["url"] + ("" if number is None else f"&sq={number}")
        return urllib.request.urlopen(
            urllib.request.Request(url, headers=fmt.get("http_headers") or {}, method=method), timeout=20)

    def new_links(self):
        if self.refreshed >= MAX_REFRESH:
            raise LiveError("YouTube stopped the download. Reload the YouTube page and press Retry in the History.")
        self.refreshed += 1
        self.log("YouTube refused the links; getting new ones")
        fresh = {f.get("format_id"): f for f in self.refresh()}
        for f in self.formats:
            if f.get("format_id") in fresh:
                f.update({k: v for k, v in fresh[f["format_id"]].items() if k in ("url", "http_headers")})

    def wait(self, seconds):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if self.stopped():
                raise Stopped
            time.sleep(0.1)

    def get(self, fmt, number, size=-1):
        """One piece, or its first size bytes. Raises Missing or Expired."""
        problem = None
        for n in range(TRIES):
            if self.stopped():
                raise Stopped
            try:
                with self.open(fmt, number) as r:
                    data = r.read(size) if size > 0 else r.read()
                if data:
                    return data
                problem = "empty"
            except urllib.error.HTTPError as e:
                if e.code in (401, 403):
                    raise Expired from e
                problem = e.code
            except OSError as e:       # no connection, or it broke off
                problem = e
            except Exception as e:     # http.client.IncompleteRead and the like
                problem = e
            if problem in ("empty", 404, 410) and n >= 1 and (self.head is None or number < self.head - 1):
                break                  # an old piece won't appear any more; a new one may
            self.wait(0.5 * 2 ** n)
        if problem in ("empty", 404, 410):
            raise Missing(number)
        raise LiveError(f"The connection to YouTube failed ({problem}). Press Retry in the History.")

    def guide_get(self, number):
        while True:
            try:
                return self.get(self.guide, number, HEAD_BYTES)
            except Expired:
                self.new_links()

    def broadcast_time(self, number):
        """When a piece was broadcast, in seconds since 1970."""
        if number not in self.seen:
            fields = dict(FIELD_RE.findall(self.guide_get(number)))
            if b"Ingestion-Walltime-Us" not in fields:
                raise LiveError(NO_FORMATS)
            self.seen[number] = int(fields[b"Ingestion-Walltime-Us"]) / 1e6
        return self.seen[number]

    def newest(self):
        """Number of the newest piece."""
        while True:
            try:
                with self.open(self.guide, method="HEAD") as r:
                    headers = r.headers
            except urllib.error.HTTPError as e:
                headers = e.headers    # some answers are errors but still have the number
                if e.code in (401, 403) and not headers.get("X-Head-Seqnum"):
                    self.new_links()
                    continue
            except OSError as e:
                raise LiveError(f"The connection to YouTube failed ({e}). Press Retry in the History.") from e
            if not (headers.get("X-Head-Seqnum") or "").isdigit():
                raise LiveError(NO_FORMATS)
            self.head = int(headers["X-Head-Seqnum"])
            return self.head

    def find(self, moment):
        """Number of the piece that was being broadcast at a moment. A stream that broke off for
        a while has holes, so a calculated number is only a first guess."""
        low, high = -1, self.head + 1           # the answer is at least low and below high
        number = self.head
        for step in range(60):
            late = moment - self.broadcast_time(number)
            if 0 <= late < self.length:
                return number
            if late >= 0:
                low = number
            else:
                high = number
            if high - low <= 1:
                break
            guess = number + int(late // self.length) if step < 8 else (low + high) // 2
            number = min(max(guess, low + 1), high - 1)
        return max(low, 0)

    def save(self, first, last, paths, progress):
        """Downloads the pieces first..last of every format into one file per format."""
        total, done, size, missing = (last - first + 1) * len(self.formats), 0, 0, 0
        with ThreadPoolExecutor(AT_ONCE) as pool:
            for fmt, path in zip(self.formats, paths):
                with open(path, "wb") as out:
                    todo, running = iter(range(first, last + 1)), deque()
                    try:
                        while True:
                            while len(running) < AT_ONCE and (n := next(todo, None)) is not None:
                                running.append((n, pool.submit(self.get, fmt, n)))
                            if not running:
                                break
                            n, job = running.popleft()
                            try:
                                data = job.result()
                            except Expired:
                                # the ones already running have the old link too: let them end, then repeat all
                                again = [n] + [m for m, _ in running]
                                for _, other in running:
                                    other.exception()
                                running.clear()
                                self.new_links()
                                running.extend((m, pool.submit(self.get, fmt, m)) for m in again)
                                continue
                            except Missing:
                                missing += 1
                                self.log(f"piece {n} is missing")
                                if n == first or missing > max(2, total // 20):
                                    raise LiveError(GONE) from None
                                data = b""
                            out.write(data)
                            done += 1
                            size += len(data)
                            progress(done, total, size)
                    except BaseException:
                        for _, job in running:
                            job.cancel()
                        raise


def choose_pieces(stream, start, end):
    """Moments (seconds since 1970) -> (first piece, last piece, where the clip starts in the first one)."""
    head = stream.newest()
    try:
        newest = stream.broadcast_time(head)
    except Missing:                    # just announced, not there yet
        stream.head = head = head - 1
        newest = stream.broadcast_time(head)
    try:
        first = stream.find(start)
        skip = start - stream.broadcast_time(first)
        # the very latest pieces may not be out yet; get() waits for them a little
        last = stream.find(end) if end < newest + stream.length else head + int((end - newest) // stream.length)
    except Missing:
        raise LiveError(GONE) from None
    if last - head > 10 / stream.length + 1:
        raise LiveError("The stream hasn't reached the end mark yet.")
    if last < first or (skip >= stream.length and first == last):
        raise LiveError("The stream was interrupted at that moment, so there is nothing to save.")
    return first, last, max(0.0, skip) if skip < stream.length else stream.length


# ---- cutting ------------------------------------------------------------------------------
def cut_command(ffmpeg, s, formats, paths, begins, skip, length, target):
    """ffmpeg command that joins picture and sound and cuts the clip. begins: each file's first
    timestamp or None; picture and sound pieces don't start at exactly the same moment."""
    cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", "-stats", "-y"]
    for path, begin in zip(paths, begins):
        shift = (begins[0] or 0) - begin if begin is not None and begins[0] is not None else 0
        at = max(0.0, skip + (shift if abs(shift) < 2 else 0))
        cmd += ["-ss", f"{at:.3f}", "-t", f"{length:.3f}", "-i", str(path)]
    sound = next((i for i, f in enumerate(formats) if has(f, "acodec")), None)
    if s["mode"] == "audio":
        cmd += ["-map", f"{sound or 0}:a:0", "-vn"]
        if s["audio_format"] == "mp3":
            cmd += ["-c:a", "libmp3lame", "-b:a", f"{s['audio_bitrate']}k"]
        elif (formats[sound or 0].get("acodec") or "").startswith("mp4a"):
            cmd += ["-c:a", "copy"]
        else:
            cmd += ["-c:a", "aac", "-b:a", f"{s['audio_bitrate']}k"]
    else:
        picture = next((i for i, f in enumerate(formats) if has(f, "vcodec")), 0)
        cmd += ["-map", f"{picture}:v:0"]
        if sound is not None:
            cmd += ["-map", f"{sound}:a:0"]
        cmd += ["-c:v", "libx264", "-c:a", "aac", "-b:a", "192k"] if s["precise_cut"] else ["-c", "copy"]
    if target.suffix in (".mp4", ".m4a"):
        cmd += ["-movflags", "+faststart"]
    return cmd + [str(target)]
