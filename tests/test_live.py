"""
Tests for clips from a running stream: python -m unittest discover tests
A small web server plays YouTube with a stream that has been running for five hours and broke off
once for 40 seconds. The test with real pictures and sound needs ffmpeg.
"""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "helper"))
import ytclip_live as L                       # noqa: E402
import test_helper                           # noqa: E402

URL = test_helper.URL

BEGAN = 1_800_000_000.0        # when piece 0 was broadcast
LENGTH = 2.0                   # seconds in a piece
HEAD = 9000                    # the newest piece, five hours in
HOLE = 8000                    # before this piece nothing was broadcast for 40 seconds
FIRST, COUNT = 7000, 20        # pieces with real pictures and sound


def broadcast(n):
    return BEGAN + n * LENGTH + (40 if n >= HOLE else 0)




def described(n, data):
    """A piece as YouTube sends it: what it is, then the media."""
    text = (f"Sequence-Number: {n}\r\nIngestion-Walltime-Us: {int(broadcast(n) * 1e6)}\r\n"
            f"Target-Duration-Us: {int(LENGTH * 1e6)}\r\n").encode()
    return (len(text) + 8).to_bytes(4, "big") + b"free" + text + data


def pieces(data, begin):
    """Splits a fragmented mp4 the way YouTube does: every piece has its own beginning (ftyp, moov),
    and its times count from the start of the stream."""
    scale = int.from_bytes(data[(at := data.index(b"mdhd") + 16):at + 4], "big")
    boxes, i = [], 0
    while i < len(data):
        size = int.from_bytes(data[i:i + 4], "big")
        boxes.append((data[i + 4:i + 8], bytearray(data[i:i + size])))
        i += size
    init, found = b"".join(b for kind, b in boxes if kind in (b"ftyp", b"moov")), []
    for (kind, box), (_, media) in zip(boxes, boxes[1:]):
        if kind == b"moof":
            at = box.index(b"tfdt") + 8       # version 1: 64 bits
            box[at:at + 8] = (int.from_bytes(box[at:at + 8], "big") + int(begin * scale)).to_bytes(8, "big")
            found.append(init + box + media)
    return found


class YouTube:
    def __init__(self):
        self.asked = []            # (format, piece) of every download
        self.media = {}            # (format, piece) -> bytes
        self.oldest = 0
        self.refuse_after = None   # links stop working after this many requests
        self.key = "0"
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def answer(self, code, body=b"", **headers):
                self.send_response(code)
                for k, v in headers.items():
                    self.send_header(k.replace("_", "-"), v)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                try:
                    self.wfile.write(body)
                except OSError:
                    pass

            def do_HEAD(self):
                self.answer(200, X_Head_Seqnum=str(HEAD))

            def do_GET(self):
                q = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
                n = int(q["sq"])
                outer.asked.append((q["f"], n))
                if outer.refuse_after is not None and q["key"] == "0" and len(outer.asked) > outer.refuse_after:
                    self.answer(403)
                elif not outer.oldest <= n <= HEAD:
                    self.answer(404)
                else:
                    self.answer(200, described(n, outer.media.get((q["f"], n), b"%s%d;" % (q["f"].encode(), n))))

            def log_message(self, *a):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def formats(self, key="0"):
        base = f"http://127.0.0.1:{self.server.server_port}/videoplayback?key={key}"
        return [{"format_id": "137", "ext": "mp4", "vcodec": "avc1.64", "acodec": "none", "tbr": 4000,
                 "target_duration": LENGTH, "url": base + "&f=v"},
                {"format_id": "140", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "tbr": 128,
                 "target_duration": LENGTH, "url": base + "&f=a"}]

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class LiveTest(unittest.TestCase):
    def setUp(self):
        self.yt = YouTube()
        self.addCleanup(self.yt.close)
        self.stopped = False
        self.stream = L.Stream(self.yt.formats(), lambda: self.yt.formats("1"), lambda: self.stopped)
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.paths = [Path(t.name) / "v", Path(t.name) / "a"]

    def choose(self, start, end):
        return L.choose_pieces(self.stream, start, end)

    def test_finds_the_pieces_without_going_through_the_stream(self):
        for n in (0, 3, 4321, HOLE - 1, HOLE, HOLE + 500):
            self.stream.seen.clear()
            self.yt.asked.clear()
            first, last, skip = self.choose(broadcast(n) + 0.5, broadcast(n) + 0.5 + 6)
            self.assertEqual(first, n)
            self.assertAlmostEqual(skip, 0.5, 3)
            self.assertEqual(last, n if n == HOLE - 1 else n + 3)      # after HOLE - 1 comes the hole
            self.assertLess(len(self.yt.asked), 25)

    def test_a_clip_up_to_this_moment(self):
        first, last, _ = self.choose(broadcast(HEAD - 5), broadcast(HEAD) + 1)
        self.assertEqual((first, last), (HEAD - 5, HEAD))
        with self.assertRaisesRegex(L.LiveError, "hasn't reached"):
            self.choose(broadcast(HEAD - 5), broadcast(HEAD) + 60)

    def test_nothing_was_broadcast_then(self):
        with self.assertRaisesRegex(L.LiveError, "interrupted"):
            self.choose(broadcast(HOLE) - 30, broadcast(HOLE) - 10)

    def test_a_part_youtube_no_longer_has(self):
        self.yt.oldest = 5000
        with self.assertRaisesRegex(L.LiveError, "no longer keeps"):
            self.choose(broadcast(100), broadcast(110))

    def test_saves_the_pieces_in_order_even_when_the_links_expire(self):
        self.stream.newest()
        self.yt.refuse_after = 25
        steps = []
        self.stream.save(100, 139, self.paths, lambda done, total, size: steps.append((done, total)))
        for path, f in zip(self.paths, "va"):
            self.assertEqual(re.findall(rb"([va])(\d+);", path.read_bytes()),
                             [(f.encode(), str(n).encode()) for n in range(100, 140)])
        self.assertEqual(steps[-1], (80, 80))
        self.assertEqual(self.stream.refreshed, 1)

    def test_cancel(self):
        self.stream.newest()

        def progress(done, total, size):
            self.stopped = True
        with self.assertRaises(L.Stopped):
            self.stream.save(100, 4000, self.paths, progress)
        self.assertLess(len(self.yt.asked), 40)


FAKE_YTDLP = f"""#!{sys.executable}
import os, sys
a = sys.argv
if "--version" in a:
    print("2026.12.12")
elif "--live-from-start" in a:
    if "--cookies" in a:
        sys.exit("ERROR: [youtube] No video formats found!")
    print("A stream")
    print(open(os.environ["FAKE_INFO"]).read())
"""


@unittest.skipUnless(os.name != "nt" and shutil.which("ffmpeg") and shutil.which("ffprobe"), "needs ffmpeg, on Linux or Mac")
class LiveClipTest(test_helper.HelperCase):
    """The whole way through the real helper. Brightness tells the second a picture belongs to."""

    def setUp(self):
        super().setUp()
        self.yt = YouTube()
        self.addCleanup(self.yt.close)
        for kind, source, codec in (
                ("v", ["-f", "lavfi", "-i", "color=s=64x64:r=25,format=gray,geq=lum='20+5*floor(T)'"],
                 ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-bf", "0", "-g", "50"]),
                ("a", ["-f", "lavfi", "-i", "aevalsrc='0.5*sin(880*t)*mod(floor(t),2)':s=48000"], ["-c:a", "aac"])):
            whole = self.home / f"{kind}.mp4"
            subprocess.run(["ffmpeg", "-v", "error", *source, "-t", str(COUNT * LENGTH), *codec, "-frag_duration", str(int(LENGTH * 1e6)),
                            "-movflags", "empty_moov+default_base_moof", str(whole)], check=True)
            for i, piece in enumerate(pieces(whole.read_bytes(), FIRST * LENGTH)):
                self.yt.media[kind, FIRST + i] = piece
        (self.bin / "yt-dlp").write_text(FAKE_YTDLP)
        for name in ("ffmpeg", "ffprobe"):
            (self.bin / name).write_text(f'#!/bin/sh\nexec "{shutil.which(name)}" "$@"\n')   # not a link: tests write here
            (self.bin / name).chmod(0o755)
        self.info = self.home / "info.json"

    def clip(self, start, end, settings=None, formats=None, **more):
        """start and end: seconds after the first piece with media."""
        self.info.write_text(json.dumps({"live_status": "is_live", "release_timestamp": BEGAN - 7,
                                         "requested_formats": formats or self.yt.formats()}))
        self.write("settings.json", {"dest": str(self.dest), **(settings or {})})
        self.start(FAKE_INFO=str(self.info), no_proxy="127.0.0.1")
        zero = broadcast(FIRST)
        self.tell(type="download", url=URL, live="now", start=14000 + start, end=14000 + end,
                  start_at=zero + start, end_at=zero + end, cookies="# x\na\nb\n", **more)
        return self.wait_for("done", timeout=60)

    def seconds(self, path):
        """The second each picture belongs to."""
        raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vf", "scale=1:1:flags=area,format=gray", "-f", "rawvideo",
                              "-fps_mode", "passthrough", "-"], capture_output=True, check=True).stdout
        return [round((x - 20) / 5) for x in raw]

    def duration(self, path):
        return float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1",
                                     str(path)], capture_output=True, text=True, check=True).stdout)

    def test_exact_clip(self):
        done = self.clip(5, 15, {"precise_cut": True})
        self.assertEqual(done["result"], "ok", done)
        self.assertEqual(Path(done["file"]).name, "A stream [03.53.25 - 03.53.35].mp4")
        self.assertAlmostEqual(self.duration(done["file"]), 10, delta=0.1)
        shown = self.seconds(done["file"])
        self.assertEqual((shown[1], shown[-2], len(set(shown[1:-1]))), (5, 14, 10))
        # the sound is on in odd seconds, so it must be on in the clip's first second and off in the next
        loud = []
        for at in (0.3, 1.3, 2.3):
            raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(at), "-t", "0.4", "-i", done["file"], "-f", "u8", "-ac", "1", "-"],
                                 capture_output=True, check=True).stdout
            loud.append(max(raw) > 150)
        self.assertEqual(loud, [True, False, True])
        self.assertEqual([p.name for p in self.dest.iterdir()], [Path(done["file"]).name])
        self.assertEqual({n for _, n in self.yt.asked if (("v", n)) in self.yt.asked}, set(range(FIRST + 2, FIRST + 8)))

    def test_quick_clip(self):
        done = self.clip(5, 15)
        self.assertEqual(done["result"], "ok", done)
        self.assertAlmostEqual(self.duration(done["file"]), 10, delta=1.2)      # begins at the picture before the mark
        shown = self.seconds(done["file"])
        self.assertTrue(set(range(5, 15)) <= set(shown), shown)

    def test_only_the_sound(self):
        done = self.clip(5, 15, formats=self.yt.formats()[1:], mode="audio")
        self.assertEqual(done["result"], "ok", done)
        self.assertTrue(done["file"].endswith(".mp3"))
        self.assertAlmostEqual(self.duration(done["file"]), 10, delta=0.2)

    def test_formats_that_dont_come_in_pieces(self):
        done = self.clip(5, 15, formats=[{"format_id": "18", "url": "http://127.0.0.1:9/x"}])
        self.assertEqual(done["result"], "error")
        self.assertIn("No video formats found", done["message"])


if __name__ == "__main__":
    unittest.main()
