"""
Tests for the helper: python -m unittest discover tests
They run the real helper with a stand-in yt-dlp, so nothing is downloaded. Linux or Mac only.
"""

import json
import os
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

HOST = Path(__file__).resolve().parent.parent / "helper" / "ytclip_host.py"
sys.path.insert(0, str(HOST.parent))
import ytclip_engine as E          # noqa: E402

URL = "https://www.youtube.com/watch?v=aaaaaaaaaaa"
COOKIES = "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tsecret\n"

FAKE_YTDLP = f"""#!{sys.executable}
import os, sys, time
a = sys.argv
if "--version" in a:
    print("2026.12.12")
elif "-U" in a:
    time.sleep(2)
    print("Updated")
    sys.exit(int(os.environ.get("FAKE_UPDATE_CODE", "0")))
elif a[-1].endswith("live0000000") and "!is_live" in a:
    print("[download] Title does not pass filter (!is_live), skipping ..")
else:
    print("[download]  10.0% of 5MiB at 1MiB/s ETA 00:09", flush=True)
    folder = a[a.index("-P") + 1]
    open(os.path.join(folder, "part.mp4.part"), "w").write("half")
    time.sleep(float(os.environ["FAKE_SECONDS"]))
    out = os.path.join(folder, "Title.mp4")
    open(out, "w").write("video")
    open(a[a.index("--print-to-file") + 2], "w").write(out + "\\n")
"""
FAKE_DENO = """#!/bin/sh
echo "$@" >> "$0.log"
"""


class HelperCase(unittest.TestCase):
    """Starts the real helper in a folder of its own."""

    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.home = Path(t.name)
        self.root = self.home / "ClipCut"
        self.bin = self.root / "bin"
        self.temp = self.home / "temp"
        self.dest = self.home / "clips"
        self.bin.mkdir(parents=True)
        self.temp.mkdir()
        for name, code in (("yt-dlp", FAKE_YTDLP), ("ffmpeg", "#!/bin/sh\n"), ("deno", FAKE_DENO)):
            (self.bin / name).write_text(code)
            (self.bin / name).chmod(0o755)
        self.write("settings.json", {"dest": str(self.dest)})
        self.write("state.json", {"last_update": time.time()})

    def write(self, name, data):
        (self.root / name).write_text(json.dumps(data))

    def start(self, seconds="0", **more):
        env = dict(os.environ, LOCALAPPDATA=str(self.home), TMPDIR=str(self.temp), FAKE_SECONDS=seconds, **more,
                   https_proxy="http://127.0.0.1:9")      # no network: the new-version check fails at once
        self.p = subprocess.Popen([sys.executable, "-B", str(HOST)], stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, env=env)
        self.addCleanup(self.stop)
        self.msgs = []
        self.reader = threading.Thread(target=self.read, daemon=True)
        self.reader.start()

    def stop(self):
        self.p.kill()
        self.p.wait()
        self.reader.join(5)
        self.p.stdin.close()
        self.p.stdout.close()

    def read(self):
        while True:
            head = self.p.stdout.read(4)
            if len(head) < 4:
                return
            self.msgs.append(json.loads(self.p.stdout.read(struct.unpack("<I", head)[0])))

    def tell(self, **msg):
        data = json.dumps(msg).encode()
        self.p.stdin.write(struct.pack("<I", len(data)) + data)
        self.p.stdin.flush()

    def wait_for(self, kind, count=1, timeout=15):
        end = time.time() + timeout
        while time.time() < end:
            found = [m for m in self.msgs if m["type"] == kind]
            if len(found) >= count:
                return found[-1]
            time.sleep(0.05)
        self.fail(f"no {kind} message; got {self.msgs}")


@unittest.skipIf(os.name == "nt", "the stand-in programs need Linux or Mac")
class HelperTest(HelperCase):
    def test_same_name_never_overwrites(self):
        self.start()
        for n in (1, 2, 3):
            self.tell(type="download", url=URL, cookies=COOKIES)
            self.assertEqual(self.wait_for("done", n)["result"], "ok")
            time.sleep(0.2)
        self.assertEqual(sorted(p.name for p in self.dest.iterdir()),
                         ["Title (2).mp4", "Title (3).mp4", "Title.mp4"])
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_clip_times_in_the_file_name(self):
        def name(start, end):
            cmd = E.build_command("yt-dlp", E.DEFAULTS, URL, start, end, "folder", "path.txt")
            return cmd[cmd.index("-o") + 1].replace("%(title).135B", "Title")
        self.assertEqual(name(4.7, 107.2), "Title [00.00.04 - 00.01.47].%(ext)s")
        self.assertEqual(name(None, 3723), "Title [00.00.00 - 01.02.03].%(ext)s")
        self.assertEqual(name(107, None), "Title [00.01.47 - end].%(ext)s")
        self.assertEqual(name(None, None), "Title.%(ext)s")

    def test_resolution_for_one_download(self):
        self.start()
        for n, (choice, sort) in enumerate((("720p", "vcodec:h264,lang,res:720,"), (None, "vcodec:h264,lang,res:1080,"),
                                            ("2160p", "lang,res:2160,vcodec:h264,"), ("junk", "vcodec:h264,lang,res:1080,")), 1):
            self.tell(type="download", url=URL, max_res=choice)
            self.assertEqual(self.wait_for("done", n)["result"], "ok")
            time.sleep(0.2)
            commands = [x for x in (self.root / "helper.log").read_text().splitlines() if "> " in x and " -S " in x]
            self.assertIn(f" -S {sort}", commands[-1])
        self.tell(type="ping", id=1)
        self.assertEqual(self.wait_for("reply")["settings"]["max_res"], "1080p")   # Settings stay as they were

    def test_installer_and_extension_have_the_same_version(self):
        repo = HOST.parent.parent
        version = json.loads((repo / "extension" / "manifest.json").read_text())["version"]
        self.assertIn(f'#define AppVersion "{version}"', (repo / "installer" / "ClipCut.iss").read_text())

    def test_old_work_folders_are_removed_unless_finished(self):
        self.dest.mkdir()
        old = E.make_work_dir(self.dest)
        unfinished = E.make_work_dir(self.dest)
        (old / "path.txt").write_text("x")
        for p in (old, unfinished):
            os.utime(p, (0, 0))
        E.remove_old_work_dirs(self.dest)
        self.assertEqual(list(self.dest.iterdir()), [old])

    def test_closing_the_browser_leaves_nothing_behind(self):
        self.start("30")
        self.tell(type="download", url=URL, cookies=COOKIES)
        self.wait_for("progress", 2)
        self.assertEqual(len(list(self.temp.iterdir())), 1)
        self.p.stdin.close()
        self.p.wait(8)
        self.assertEqual(list(self.temp.iterdir()), [])
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_old_cookie_files_are_removed(self):
        (self.temp / "ytclip_ck_old.txt").write_text(COOKIES)
        self.start()
        self.tell(type="ping", id=1)
        self.wait_for("reply")
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_download_waits_for_the_weekly_update(self):
        self.write("state.json", {"last_update": 0})
        self.start()
        self.tell(type="ping", id=1)
        self.tell(type="download", url=URL)
        self.assertEqual(self.wait_for("done")["result"], "ok")
        self.assertIn("Updating yt-dlp first", self.wait_for("status")["text"])
        self.assertEqual((self.bin / "deno.log").read_text().strip(), "upgrade")

    def test_failed_update_is_tried_again_the_same_day(self):
        self.write("state.json", {"last_update": 0})
        self.start(FAKE_UPDATE_CODE="1")
        self.tell(type="ping", id=1)
        self.tell(type="download", url=URL)
        self.wait_for("done")
        age = time.time() - json.loads((self.root / "state.json").read_text())["last_update"]
        self.assertTrue(6 * 24 * 3600 < age < 7 * 24 * 3600, age)

    def test_live_stream_is_refused(self):
        self.start()
        self.tell(type="download", url="https://www.youtube.com/watch?v=live0000000")
        done = self.wait_for("done")
        self.assertEqual(done["result"], "error")
        self.assertIn("still live", done["message"])

    def test_private_download_is_not_logged(self):
        self.start()
        self.tell(type="download", url=URL, private=True)
        self.assertEqual(self.wait_for("done")["result"], "ok")
        time.sleep(0.2)
        text = (self.root / "helper.log").read_text()
        self.assertNotIn("aaaaaaaaaaa", text)
        self.assertNotIn("Title", text)
        self.tell(type="download", url=URL)
        self.wait_for("done", 2)
        self.assertIn("aaaaaaaaaaa", (self.root / "helper.log").read_text())

    def test_making_it_smaller_never_makes_it_bigger(self):
        self.write("settings.json", {"dest": str(self.dest), "compress": True})
        self.start()
        for n, (made, kept) in enumerate((("much bigger", "video"), ("tiny", "tiny")), 1):
            (self.bin / "ffmpeg").write_text(f"#!/bin/sh\nfor last; do :; done\nprintf '{made}' > \"$last\"\n")
            self.tell(type="download", url=URL)
            done = self.wait_for("done", n)
            self.assertEqual((done["result"], Path(done["file"]).read_text()), ("ok", kept))
            time.sleep(0.2)

    def test_resolution_above_1080p_comes_before_h264(self):
        def sort(res):
            cmd = E.build_command("yt-dlp", dict(E.DEFAULTS, max_res=res), URL, None, None, "folder", "path.txt")
            return cmd[cmd.index("-S") + 1]
        self.assertTrue(sort("2160p").startswith("lang,res:2160,vcodec:h264,"))
        self.assertTrue(sort("1080p").startswith("vcodec:h264,lang,res:1080,"))

    def test_cancel_while_waiting_for_the_update(self):
        self.write("state.json", {"last_update": 0})
        self.start()
        self.tell(type="ping", id=1)
        self.tell(type="download", url=URL)
        self.wait_for("status")
        self.tell(type="cancel")
        self.assertEqual(self.wait_for("done")["result"], "cancelled")
        self.assertEqual(list(self.dest.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
