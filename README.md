<p align="center">
  <img src="build/icon.png" width="128" alt="">
</p>

<h1 align="center">Social Video Utility</h1>

<p align="center">Browse X and save any post’s videos and photos with one click.</p>

---

## Saving a post

There are several ways to download, so use whichever is closest:

- **In the feed:** every post with media gets a download button next to Share. It fills in as the download progresses and turns into a checkmark once the post is saved, including on later visits.
- **Paste a link:** paste an X post link into the field at the top and the download starts immediately. Several links pasted at once are all queued.
- **From the clipboard:** copy a link in any app and switch back. The app offers to download it.
- **Right-click** any post link and choose *Download Linked Post*.
- **Drag** a post link onto the window.
- **Download All:** on a profile, search or timeline, save every video on screen, or let the app scroll and collect them for you.

Posts with only photos are saved at original resolution. Multi-video posts are saved as numbered files. Posts you’ve already downloaded are recognised and skipped, and the app offers to reveal the existing file instead.

## Features

- Built-in player: watch videos and view photos without leaving the app, Quick Look style (select a download and press `Space`), with full screen and stepping between downloads
- Download queue with live size, speed and time remaining; cancel, retry and *Show in Folder*
- Several X accounts, each with its own isolated session; switch from the sidebar
- Sign in inside the app, or import an existing session from Chrome, Firefox, Brave, Edge, Vivaldi or Opera
- Light and dark appearance that follows the system
- Native notifications and taskbar progress
- Available in English, Turkish, Spanish, Italian, German, Chinese and Arabic

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Focus the link field | `Ctrl` `L` |
| Download the link on the clipboard | `Ctrl` `Shift` `V` |
| Browse / Downloads | `Ctrl` `1` / `Ctrl` `2` |
| Settings | `Ctrl` `,` |
| Back / Forward / Reload | `Alt` `←` / `Alt` `→` / `Ctrl` `R` |
| Play the selected download / remove it | `Space` or `Enter` / `Delete` |
| In the player: play-pause, seek 5 s, previous-next download | `Space`, `←` `→`, `↑` `↓` |
| In the player: full screen, mute, close | `F`, `M`, `Esc` |

On macOS use `⌘` instead of `Ctrl`.

## Install

Download the file for your system from the [latest release](https://github.com/kaptanoguz/SocialVideoUtility/releases/latest).

**Linux (Debian, Ubuntu, Mint):**

```bash
sudo apt install ./social-video-utility_2.1.0_amd64.deb
```

**Linux (AppImage):**

```bash
chmod +x Social-Video-Utility-2.1.0.AppImage && ./Social-Video-Utility-2.1.0.AppImage
```

**Windows:** run `SocialVideoUtility-2.1.0-portable.exe`; it needs no installation.

**macOS:** open `Social-Video-Utility-2.1.0-arm64.dmg` (Apple silicon) or `Social-Video-Utility-2.1.0-x64.dmg` (Intel) and drag the app to Applications. A `.zip` of the app is also provided. The app isn’t notarized, so macOS blocks the first launch: open it once, then choose *Open Anyway* in System Settings › Privacy & Security.

Downloads are handled by [yt-dlp](https://github.com/yt-dlp/yt-dlp). On first launch the app fetches the latest release into its own data folder and keeps it updated, so there is nothing to install by hand. On Linux this needs `python3`, which is present on all mainstream distributions.

## Build from source

```bash
git clone https://github.com/kaptanoguz/SocialVideoUtility.git
cd SocialVideoUtility
npm install
npm start
```

Run the tests with `npm test`. Package with `npm run dist:linux`, `npm run dist:win` or `npm run dist:mac` (the macOS build needs a Mac). On drives without symlink support (exFAT, FAT32), install with `npm install --no-bin-links`; the npm scripts don't rely on bin links.

### Project layout

```
main/            Electron main process
  main.js        windows, menus, IPC
  downloader.js  download queue (drives yt-dlp, falls back to photos)
  engine.js      finds, installs and updates yt-dlp
  accounts.js    one persistent session per account, browser import
  store.js       JSON settings and history
src/
  app/           main window
  settings/      Settings window
  preload/       bridges for the windows and for the X page
  shared/        strings, icons, link parsing, design tokens
test/            unit tests (node:test)
```

Settings, accounts and download history are stored in the app’s data folder (`~/.config/Social Video Utility` on Linux).

## Legal notice

This software is for personal and educational use. You are responsible for following the terms of service of the platforms you use and the copyright of the content you download. It is provided as is, without warranty.

## License

MIT. See [LICENSE](LICENSE).
