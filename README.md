<div align="center">

<img src="extension/icons/icon128.png" width="96" alt="ClipCut icon">

# ClipCut for YouTube

**Mark it. Cut it. Keep it.**

Save just the part of a YouTube video you need, right from the player.
No copying links, no typing times, no download websites.

Meant for **openly licensed videos** (such as [Creative Commons](https://support.google.com/youtube/answer/2797468)),
your own uploads, and videos whose owner lets you save them.

[![Download](https://img.shields.io/github/v/release/GamalOthman/ClipCut-for-YouTube?label=download&color=d93025)](https://github.com/GamalOthman/ClipCut-for-YouTube/releases/latest)
![Windows 10 | 11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D6)
![Edge | Chrome | Brave](https://img.shields.io/badge/Edge%20%7C%20Chrome%20%7C%20Brave-111%2B-0A7CFF)
![Powered by yt-dlp](https://img.shields.io/badge/powered%20by-yt--dlp-red)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)

<img src="docs/screenshots/scissors-menu.png" width="820" alt="The ClipCut scissors menu inside the YouTube player, with the marked part shown in yellow on the progress bar">

</div>

---

## Why ClipCut?

You're watching a two-hour video and only need four minutes of it. Normally that means copying the link, finding a downloader, guessing timestamps, then trimming the file in an editor.

With ClipCut you press **`[`** where the part starts, **`]`** where it ends (or drag the two marks on the progress bar), and click **Download**. Done. The clip lands in your Downloads folder while you keep watching.

## Features

| | |
|---|---|
| ✂️ **Cut while you watch** | A small scissors icon sits in YouTube's own player bar. Click it, then drag the start and end on the progress bar or type exact times. The `[` and `]` keys mark too (any keyboard layout, even in full screen). |
| 🎯 **See exactly what you'll get** | The marked part glows on the progress bar. Jump to a mark, nudge it by ±1 second, or **Preview** the clip before downloading. |
| 🎬 **Video or audio** | MP4 or MKV up to 4K, or MP3 / M4A audio only. Optional precise cutting and file shrinking. |
| 📥 **Keeps going in the background** | Leave the page, open other tabs, queue more downloads. Progress shows on the toolbar icon, and a Windows notification tells you when it's saved. |
| 🔁 **Remembers your downloads** | The toolbar drop-down lists your last 50 downloads. If one failed, or the browser closed halfway, press **Retry**. |
| 🖱️ **Right-click to grab a whole video** | Right-click any YouTube link → **ClipCut for YouTube** → **Download whole video**, or just its audio. |
| 🔐 **Works with your login** | Uses your YouTube sign-in from the browser, so "confirm you're not a bot" isn't a problem. Cookies never leave your PC. |
| 🧘 **Stays out of the way** | No pop-ups and no floating panels. If you're just browsing, all you see is one small icon. |
| ⚡ **Fast and up to date** | Built on [yt-dlp](https://github.com/yt-dlp/yt-dlp), which keeps up with YouTube's changes. ClipCut updates it by itself once a week. |

<div align="center">
<img src="docs/screenshots/popup.png" width="460" alt="The ClipCut toolbar drop-down with start and end marks set">
<br><sub>The toolbar drop-down: check, nudge or preview your marks, then download.</sub>
</div>

## Install

> **Needs:** Windows 10 or 11 (64-bit) and Microsoft Edge, Google Chrome or Brave.

1. **Download [`ClipCut-Setup.exe`](https://github.com/GamalOthman/ClipCut-for-YouTube/releases/latest)** and open it.
   Before it changes anything, it lists what it will install, what it will download and what you already have.
2. **Add ClipCut to your browser.** Setup opens a short guide with pictures and copy buttons. You only do this once:
   turn on **Developer mode**, click **Load unpacked**, and choose the ClipCut folder.
3. **Done.** A page tells you that everything is connected. Open any YouTube video: the ✂️ icon is in the player bar, next to the settings gear.

<div align="center">
<img src="installer/guide/edge-load-unpacked.png" width="600" alt="Edge's Extensions page with Developer mode on and the Load unpacked button outlined in red">
<br><sub>A picture from the guide: the Load unpacked button in Edge.</sub>
</div>

### Windows shows "Windows protected your PC"

That's expected. Windows shows this for new programs that don't have a paid publisher certificate, and ClipCut is a free project without one. If you downloaded `ClipCut-Setup.exe` from [this repository's Releases page](https://github.com/GamalOthman/ClipCut-for-YouTube/releases), click **More info → Run anyway**.

### What Setup puts on your PC

| | |
|---|---|
| **Where** | One folder, `%LOCALAPPDATA%\ClipCut`, for your Windows account only. No admin rights. |
| **The ClipCut helper** | A small program your browser starts when you use ClipCut. It doesn't start with Windows. |
| **Tools it needs** | [Python](https://www.python.org/), [yt-dlp](https://github.com/yt-dlp/yt-dlp), [FFmpeg](https://ffmpeg.org/) and [Deno](https://deno.com/). Setup uses the ones you already have and downloads only what's missing (about 270 MB if you have none) from python.org and GitHub. |
| **Registry** | One entry each for Edge, Chrome and Brave, so they can find the helper, and the usual uninstall entry. |
| **Your YouTube sign-in** | Stays on your PC. It's used only to download from YouTube, through a temporary file that's deleted right after. |

## How to use it

| To… | Do this |
|---|---|
| Mark the start / end | Click ✂️ and drag the two marks, change the minutes or seconds in the box above each (or in the drop-down), or press `[` / `]` |
| Download the marked part | Click **Download** next to the end mark. The drop-down opens: choose what you want, then **Download clip** |
| Download only the sound | Choose **Audio only** in the drop-down, or right-click a video link (MP3 at 192 kbps unless you change it in Settings) |
| Download the whole video | Click the **ClipCut** icon in the toolbar → **Whole video**, or right-click a video link |
| Check, nudge or preview marks | Click the **ClipCut** icon in the toolbar |
| Watch progress, cancel, see the queue | Click the **ClipCut** icon in the toolbar |
| Try a failed download again, or find a saved file | **ClipCut** icon in the toolbar → **History** → **Retry** or **Show** |
| Choose the resolution for one video | Click the **ClipCut** icon in the toolbar and pick it next to **Video** (it lists what the video has, up to 2160p) |
| Change the colors | Toolbar icon → **Settings** → **Look**: Classic, Ice or Fire |
| Change the usual resolution, format, folder, notifications | Toolbar icon → **Settings** |

A new clip begins as 30 seconds from where you are in the video; **Download** appears once you set the end. Click ✂️ again to put the marks away. If you mark only the end, the clip starts at 0:00. Files go to `Downloads\YouTube Clips` unless you pick another folder.

**History:** the list stays in your browser on this PC. **Clear list** empties it without touching your files, and downloads from private windows are never stored or written to the log.

**Live streams:** you can save a part that has already aired while the stream is still running, as far back as YouTube lets you rewind. Times count from the stream start. ClipCut downloads only that part, so it doesn't matter how long the stream has been running. If YouTube no longer has that part, press **Retry** in the History after the stream ends. The whole stream can be saved once it's over; finished streams work like any other video.

## How it works

```mermaid
flowchart LR
  A["ClipCut extension<br/>(scissors icon, keys, toolbar drop-down)"] -- "native messaging" --> B["ClipCut helper<br/>(small Python program on your PC)"]
  B --> C["yt-dlp"]
  C --> D["ffmpeg<br/>(joins & cuts)"]
  C --> E["Deno<br/>(solves YouTube's puzzle)"]
  D --> F["📁 your clip"]
```

Browsers don't let extensions run programs, so ClipCut has two parts. The **extension** reads where you are in the video and keeps the download queue. The **helper**, which your browser starts in the background, runs [yt-dlp](https://github.com/yt-dlp/yt-dlp) on your PC and reports progress back. Everything happens on your computer.

## Updating

- **yt-dlp:** updates itself about once a week, together with Deno if Setup downloaded it. A download you start meanwhile waits and then begins. If downloads suddenly stop working, open **Settings → Update tools**.
- **ClipCut:** when a new version is out, the toolbar drop-down shows a link. Download the new `ClipCut-Setup.exe` and open it (it keeps your settings and anything it already downloaded), then follow its guide: click reload on ClipCut on the Extensions page and refresh your YouTube tabs. ClipCut never updates itself.
- **Coming from 2.2.0 or older (`Setup.bat`):** just open `ClipCut-Setup.exe`. It updates the same folder.

## Uninstall

Open Windows **Settings → Apps**, find **ClipCut for YouTube** and choose **Uninstall**. This deletes everything Setup downloaded, plus settings and the log. Your clips and the tools you installed yourself stay. Then click **Remove** on ClipCut on your browser's Extensions page (`edge://extensions`, `chrome://extensions` or `brave://extensions`).

## FAQ

<details>
<summary><b>Is it safe? What does it do with my cookies?</b></summary>

ClipCut is open source, so you can read every line. Your YouTube cookies are passed only to yt-dlp on your own PC, in a temporary file that's deleted right after the download. Your cookies go to no server except YouTube itself. ClipCut has no server, account, ads or tracking. About once a week it asks GitHub whether yt-dlp, Deno or ClipCut has a new version.
</details>

<details>
<summary><b>Why isn't it in the Chrome Web Store or Edge Add-ons?</b></summary>

Chrome's store doesn't accept extensions that download YouTube videos, even openly licensed ones, and a store can't install the helper program anyway. That's why ClipCut is installed from this page in developer mode.
</details>

<details>
<summary><b>Why does Setup download things?</b></summary>

ClipCut needs yt-dlp, ffmpeg, Deno and Python to do the actual downloading. Setup reuses any that are already on your PC and downloads only what's missing, from the official sources (python.org and GitHub releases).
</details>

<details>
<summary><b>Downloads are slow. Why?</b></summary>

Some networks, especially office networks, inspect or limit large downloads. Try another connection, such as a phone hotspot, to check. ClipCut already downloads several pieces at once.
</details>

<details>
<summary><b>Mac, Linux or Firefox?</b></summary>

Not yet. ClipCut is Windows-only for now, and works with Edge, Chrome and Brave (version 111 or newer).
</details>

## Troubleshooting

| You see | Fix |
|---|---|
| "The helper isn't installed" | Run `ClipCut-Setup.exe`, then refresh the YouTube tab. |
| "The helper doesn't accept this extension" | Run `ClipCut-Setup.exe` again. |
| "Missing: yt-dlp / ffmpeg / deno" | Run `ClipCut-Setup.exe` again. |
| "Reload this YouTube page" (in the drop-down) | Press F5 on the YouTube tab. |
| "This stream is still live" | The whole stream can only be saved after it ends. Mark a part of it to save that now. |
| "YouTube no longer keeps that part of the running stream" | Wait until the stream ends, then press **Retry** in the History. |
| "YouTube's puzzle couldn't be solved" | **Settings → Update tools**. |
| Setup fails while downloading | Your network may block it; try another network and run `ClipCut-Setup.exe` again. |

The helper keeps a log at `%LOCALAPPDATA%\ClipCut\helper.log`. Attach it when you [open an issue](https://github.com/GamalOthman/ClipCut-for-YouTube/issues), after checking that it contains nothing you'd rather keep private.

## What ClipCut is for

ClipCut is made for saving parts of videos you're allowed to save:

- **Openly licensed videos**, such as Creative Commons. To find them, search on YouTube and choose **Filters → Creative Commons**. The licence is shown in the video's description. Remember to credit the creator.
- **Your own uploads.**
- **Videos whose owner gave you permission.**

Please don't use it for anything else. YouTube's terms of service don't allow downloading in general, whatever the video's licence, so check them too. You are responsible for how you use ClipCut. ClipCut doesn't remove copy protection (DRM).

ClipCut is an independent project and is not affiliated with or endorsed by YouTube or Google. YouTube is a trademark of Google LLC.

## Credits

ClipCut stands on the shoulders of great open-source projects:
[yt-dlp](https://github.com/yt-dlp/yt-dlp) (Unlicense) ·
[FFmpeg](https://ffmpeg.org/) (GPL build from [yt-dlp/FFmpeg-Builds](https://github.com/yt-dlp/FFmpeg-Builds)) ·
[Deno](https://deno.com/) (MIT) ·
[Python](https://www.python.org/) (PSF License).
Setup downloads them from their official sources; they are not included in this repository.

Screenshots show frames from *Big Buck Bunny* © Blender Foundation ([peach.blender.org](https://peach.blender.org)), licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).

## Build the installer yourself

`ClipCut-Setup.exe` is made from this repository with [Inno Setup](https://jrsoftware.org/isinfo.php) 6.7 or newer: open `installer\ClipCut.iss` and click **Compile**. The result is in `dist`. GitHub also [builds and tests it on Windows](.github/workflows/installer.yml) for every change.

## Made with Claude

ClipCut was designed and built with the help of [Claude](https://claude.ai), Anthropic's AI assistant.

## License

[GPL-3.0](LICENSE) © [GamalOthman](https://github.com/GamalOthman)

<div align="center">

If ClipCut saves you time, a ⭐ on the repo helps others find it.

</div>
