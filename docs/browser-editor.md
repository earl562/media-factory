### Watch a Kick player and edit locally

Install the project's Bun dependencies, the Playwright Chromium browser
(`bunx playwright install chromium`), FFmpeg with ffprobe, Node.js, and the
Python dependencies in requirements.txt. On Linux install DejaVu fonts.

Launch the desktop window with `bun run desktop` (requires Python with Tk).
Enter a Kick channel, select the local-edit permission basis, and start capture.

For command-line use with footage you own or have creator authorization to edit, run the following
with the actual channel URL and the evidence for that permission.

```sh
bun run watch --url https://kick.com/CHANNEL --seconds 30 \
  --basis creator_authorized --evidence "REFERENCE_TO_PERMISSION" --once
```

The browser captures a playing segment with audio. The local desktop process
converts it to MP4, registers it, and uses the existing editor to produce a
vertical clip. The command prints the finished video path. Open the local
review desk with `bun run start` to review the result. Remove `--once` to
repeat until Ctrl-C. Capture pauses during conversion and rendering, so this
mode samples a channel in intervals. Each successful interval keeps a source
and an edit on disk. The watcher never submits either to a publishing service.

For API-backed discovery, configure KICK_APP_ACCESS_TOKEN in the environment
used to launch the desktop app. Each Kick capture first checks the requested
channel through the official channels endpoint. Only a matching live channel
proceeds to browser recording. Repeat mode checks again after a failed lookup
or an offline result. Without a token the watcher opens the player directly.
Postiz is independent of recording.
