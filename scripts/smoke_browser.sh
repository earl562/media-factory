#!/usr/bin/env bash
# Exercise the desktop watcher, rolling capture, local editor, and feedback workspace.
set -euo pipefail

work=$(mktemp -d)
export MEDIA_FACTORY_DATA_DIR="$work/data" PORT=39384
mkdir "$work/site" "$work/bin"
pids=()
cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
  rm -rf "$work"
}
trap cleanup EXIT

# Serve a real-time local HLS stream. Only Kick discovery is replaced for CI.
ffmpeg -nostdin -hide_banner -loglevel error -re -f lavfi -i testsrc2=size=320x180:rate=12 \
  -f lavfi -i sine=frequency=660 -af volume=4 -c:v libx264 -threads 1 -preset ultrafast \
  -pix_fmt yuv420p -g 12 -sc_threshold 0 -c:a aac -f hls -hls_time 1 -hls_list_size 8 \
  -hls_flags delete_segments+temp_file "$work/site/live.m3u8" &
pids+=("$!")
python3 -m http.server 39385 --bind 127.0.0.1 --directory "$work/site" >"$work/http.log" 2>&1 &
pids+=("$!")
export TEST_STREAM_URL=http://127.0.0.1:39385/live.m3u8
cat >"$work/bin/yt-dlp" <<'SH'
#!/usr/bin/env bash
set -eu
case " $* " in
  *" -J "*) echo '{"is_live":true,"title":"Generated clip for QA"}' ;;
  *" -g "*) echo "$TEST_STREAM_URL" ;;
  *) exit 2 ;;
esac
SH
chmod +x "$work/bin/yt-dlp"
export PATH="$work/bin:$PATH"
for _ in {1..30}; do
  if curl -fsS "$TEST_STREAM_URL" >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS "$TEST_STREAM_URL" >/dev/null

bun src/server.ts >"$work/server.log" 2>&1 &
pids+=("$!")
python3 - "$work/output-path" <<'PYGUI'
import pathlib
import sys
import time
import tkinter as tk
from scripts.watch_desktop import WatchDesktop

root = tk.Tk()
app = WatchDesktop(root)

def wait_for(predicate, seconds):
    deadline = time.monotonic() + seconds
    while not predicate() and time.monotonic() < deadline:
        root.update()
        time.sleep(0.05)
    if not predicate():
        raise AssertionError(app.log.get("1.0", "end"))

try:
    app.url.set("https://kick.com/qa-fixture")
    app.seconds.set(4)
    app.basis.set("My footage")
    app.evidence.set("Generated test pattern and sine wave for CI")
    app.repeat.set(True)
    app.start_button.invoke()
    wait_for(lambda: bool(app.latest), 150)
    app.stop_button.invoke()
    wait_for(lambda: app.state.get() == "Stopped" and not app.process, 60)
    pathlib.Path(sys.argv[1]).write_text(str(app.latest))
finally:
    app.close()
PYGUI
video=$(cat "$work/output-path")
ffprobe -v error -show_entries format=duration:stream=codec_name,width,height -of json "$video" |
  jq -e '(.format.duration | tonumber | . >= 1 and . <= 4.3) and
    any(.streams[]; .codec_name=="h264" and .width==1080 and .height==1920) and
    any(.streams[]; .codec_name=="aac")'
ffmpeg -hide_banner -i "$video" -vn -af volumedetect -f null - 2>"$work/audio.log"
awk '/mean_volume:/ {found = ($5 != "-inf" && $5 + 0 > -55)} END {exit !found}' "$work/audio.log"

node --input-type=module <<'JS'
import { chromium } from "playwright"
const browser = await chromium.launch({channel:"chrome"})
try {
  const page = await browser.newPage()
  await page.goto(`http://127.0.0.1:${process.env.PORT}/workspace`)
  await page.locator("button[data-short-id]").first().click()
  const player = page.locator("video[data-short-player]")
  await player.evaluate(async video => {
    video.muted = true
    await video.play()
  })
  await page.waitForFunction(() => document.querySelector("video[data-short-player]")?.currentTime > 0.2)
  const note = "Bring the caption in before the beat."
  await page.locator("form[data-form=short-feedback] textarea[name=note]").fill(note)
  await page.getByRole("button", { name: "Save feedback", exact: true }).click()
  const saved = page.locator("[data-feedback-history]").getByText(note, {exact:true})
  await saved.waitFor()
  await page.reload()
  await saved.waitFor()
} finally {
  await browser.close()
}
JS
if [[ -n "${ROLLING_SMOKE_PREVIEW:-}" ]]; then
  cp "$video" "$ROLLING_SMOKE_PREVIEW"
fi
