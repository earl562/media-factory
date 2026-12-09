# Media Factory desktop and review workspace

Install Bun dependencies with `bun install --frozen-lockfile`. The desktop recorder
uses Python with Tk, yt-dlp on PATH, FFmpeg with ffprobe, and the rendering
dependencies in requirements.txt. Linux also needs DejaVu fonts.

1. Run `bun run desktop`. This builds the web workspace and opens the desktop controls.
2. Enter the Kick channel, desired short length, and evidence of local editing permission.
3. Start watching. The rolling recorder uses yt-dlp for discovery and FFmpeg to
   keep a rewind buffer. Use the moment button to mark an event yourself, or
   wait for the configured audio or segment-size trigger.
4. A completed event enters the edit queue. The recorder can continue capturing
   while the editor renders. Stop ends capture and lets completed events finish editing.
5. Choose **Open workspace** to play edited shorts and save feedback against the
   selected video revision. You can also run `bun run build && bun run start`
   and visit http://127.0.0.1:3000/workspace. The desktop and server must use the same
   MEDIA_FACTORY_DATA_DIR when one is set.

The separate `bun run watch` CLI retains its browser-player capture mode.

To add an already finished portrait MP4 (H.264/AAC, up to 60 seconds), run
`bun run src/import-edits.ts exports/your-short.mp4`. The workspace saves the
original edit as a reviewable version and recognizes the same file on reimport.
