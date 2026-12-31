"""
Tries clips from a real running stream with the real helper, on a PC where ClipCut is installed:
    python tests/try_live.py https://www.youtube.com/watch?v=... [seconds ago] [length]
Uses the installed yt-dlp and ffmpeg, no cookies, and a temporary folder that is deleted at the end
(add --keep to keep the clips). Prints what YouTube said about the pieces, without links.
"""

import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "helper"))
import ytclip_engine as E          # noqa: E402
import ytclip_live as L            # noqa: E402


def look(url):
    """How the stream's pieces look, for formats in mp4 and in webm."""
    for name, choice in (("mp4", "bv*[ext=mp4][height<=1080]+ba[ext=m4a]"), ("webm", "bv*[ext=webm]+ba[ext=webm]")):
        t = time.monotonic()
        p = subprocess.run(L.info_command(E.tool("yt-dlp"), ["-f", choice], url), capture_output=True, text=True, encoding="utf-8",
                           errors="replace", env=dict(os.environ, PYTHONUTF8="1"))
        found = L.parse_info(p.stdout)
        print(f"\n== {name}: yt-dlp took {time.monotonic() - t:.1f} s")
        print("\n".join(x[:300] for x in p.stderr.splitlines()[-6:]))
        if not found:
            continue
        info = found[1]
        print("name:", found[0], "|", info.get("live_status"), "| began", info.get("release_timestamp"))
        formats = L.pieces_formats(info)
        print("formats:", [(f.get("format_id"), f.get("ext"), f.get("vcodec"), f.get("acodec"), f.get("target_duration"))
                           for f in info.get("requested_formats") or [info]])
        if not formats:
            print("NOT IN PIECES; protocols:", [f.get("protocol") for f in info.get("requested_formats") or [info]])
            continue
        s = L.Stream(formats, lambda: formats, lambda: False, print)
        try:
            head = s.newest()
            print("newest piece:", head)
            for n in (head - 2, head - int(600 / s.length), head - int(3600 / s.length), head - int(5 * 3600 / s.length)):
                for f in formats if n == head - 2 else [s.guide]:
                    t = time.monotonic()
                    try:
                        data = s.get(f, n)
                    except Exception as e:
                        print(f"  piece {n} of {f['format_id']}: {e!r}")
                        continue
                    fields = re.findall(rb"([A-Z][A-Za-z-]+): (\d+)", data[:L.HEAD_BYTES])
                    at = data.find(b"tfdt")
                    tfdt = int.from_bytes(data[at + 8:at + (16 if data[at + 4] else 12)], "big") if at > 0 else None
                    mdhd = data.find(b"mdhd")
                    scale = int.from_bytes(data[mdhd + 16:mdhd + 20], "big") if mdhd > 0 else None
                    print(f"  piece {n} of {f['format_id']}: {len(data)} bytes in {time.monotonic() - t:.2f} s, description at byte "
                          f"{data.find(b'Sequence-Number')}, time {tfdt}/{scale}")
                    print("   ", ", ".join(f"{k.decode()}={v.decode()}" for k, v in fields))
        except L.LiveError as e:
            print("PROBLEM:", e)


def clip(home, url, start_at, length, settings, **more):
    root = home / "ClipCut"
    (root / "settings.json").write_text(json.dumps({"dest": str(home / "clips"), **settings}), encoding="utf-8")
    p = subprocess.Popen([sys.executable, "-B", str(REPO / "helper" / "ytclip_host.py")], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                         env=dict(os.environ, LOCALAPPDATA=str(home)))
    data = json.dumps({"type": "download", "url": url, "live": "now", "start": 0, "end": length,
                       "start_at": start_at, "end_at": start_at + length, **more}).encode()
    t = time.monotonic()
    p.stdin.write(struct.pack("<I", len(data)) + data)
    p.stdin.flush()
    while True:
        head = p.stdout.read(4)
        if len(head) < 4:
            return print("the helper stopped")
        msg = json.loads(p.stdout.read(struct.unpack("<I", head)[0]))
        if msg["type"] == "done":
            break
    p.stdin.close()
    p.wait(20)
    print(f"\n== clip {settings or 'as usual'} {more or ''}: {msg['result']} in {time.monotonic() - t:.1f} s {msg.get('message') or ''}")
    if msg.get("file"):
        print(Path(msg["file"]).name)
        out = subprocess.run([E.tool("ffprobe"), "-v", "error", "-show_entries", "stream=codec_name,height,start_time,duration:format=duration",
                              "-of", "compact", msg["file"]], capture_output=True, text=True)
        print((out.stdout + out.stderr).strip())
        bad = subprocess.run([E.tool("ffmpeg"), "-v", "error", "-i", msg["file"], "-f", "null", "-"], capture_output=True, text=True).stderr
        print("plays without errors" if not bad.strip() else "ERRORS while playing: " + bad[:600])


def main():
    args = [a for a in sys.argv[1:] if a != "--keep"]
    url, ago, length = args[0], float(args[1]) if len(args) > 1 else 3600, float(args[2]) if len(args) > 2 else 20
    tools = E.TOOLS_FILE
    E.use_tools()
    home = Path(tempfile.mkdtemp(prefix="clipcut-try-"))
    try:
        look(url)
        (home / "ClipCut").mkdir()
        if tools.exists():
            shutil.copy(tools, home / "ClipCut")
        (home / "ClipCut" / "state.json").write_text(json.dumps({"last_update": time.time()}))
        at = time.time() - ago
        clip(home, url, at, length, {})
        clip(home, url, at, length, {"precise_cut": True})
        clip(home, url, at, length, {"max_res": "Best", "prefer_h264": False})
        clip(home, url, at, length, {}, mode="audio")
        clip(home, url, time.time() - length - 8, length, {})       # up to a moment ago
        log = (home / "ClipCut" / "helper.log").read_text(encoding="utf-8")
        print("\n== helper.log without commands")
        print("\n".join(x[:300] for x in log.splitlines() if "> " not in x[:24]))
    finally:
        if "--keep" in sys.argv:
            print("kept:", home)
        else:
            shutil.rmtree(home, ignore_errors=True)


if __name__ == "__main__":
    main()
