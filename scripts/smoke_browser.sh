#!/usr/bin/env bash
set -euo pipefail

work=$(mktemp -d)
export MEDIA_FACTORY_DATA_DIR="$work/data"
mkdir "$work/site"
ffmpeg -hide_banner -loglevel error -f lavfi -i testsrc2=size=320x180:rate=12 \
  -f lavfi -i sine=frequency=660 -t 10 -c:v libvpx -b:v 200k -c:a libopus "$work/site/sample.webm"
cat > "$work/site/index.html" <<'HTML'
<!DOCTYPE html>
<title>Media Factory browser capture check</title>
<video controls autoplay loop src="/sample.webm"></video>
HTML

python3 - "$work/site" "$work/port" <<'PY' &
import functools
import http.server
import pathlib
import sys

handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=sys.argv[1])
with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
    pathlib.Path(sys.argv[2]).write_text(str(server.server_port))
    server.serve_forever()
PY
server=$!
cleanup() {
  kill "$server" 2>/dev/null || true
  wait "$server" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT
for _ in {1..50}; do
  kill -0 "$server"
  if [[ -s "$work/port" ]]; then break; fi
  sleep 0.1
done

python3 - "http://127.0.0.1:$(cat "$work/port")/" "$work/output-path" <<'PYGUI'
import pathlib
import sys
import time
import tkinter as tk
from scripts.watch_desktop import WatchDesktop

root = tk.Tk()
app = WatchDesktop(root)
app.url.set(sys.argv[1])
app.seconds.set(2)
app.basis.set("My footage")
app.evidence.set("Generated test pattern and sine wave for CI")
app.start_button.invoke()
deadline = time.monotonic() + 180
try:
    while app.process and time.monotonic() < deadline:
        root.update()
        time.sleep(0.05)
    assert app.state.get() == "Finished" and app.latest, app.log.get("1.0", "end")
    pathlib.Path(sys.argv[2]).write_text(str(app.latest))
finally:
    app.close()
PYGUI
video=$(cat "$work/output-path")
ffprobe -v error -show_entries format=duration:stream=codec_name,width,height -of json "$video" |
  jq -e '(.format.duration | tonumber | . >= 1 and . <= 3) and
    any(.streams[]; .codec_name=="h264" and .width==1080 and .height==1920) and
    any(.streams[]; .codec_name=="aac")'
# The rendered clip must retain audible player audio, not just contain an AAC track.
ffmpeg -hide_banner -i "$video" -vn -af volumedetect -f null - 2>"$work/audio.log"
awk '/mean_volume:/ {found = ($5 != "-inf" && $5 + 0 > -55)} END {exit !found}' "$work/audio.log"
if [[ -n "${BROWSER_SMOKE_PREVIEW:-}" ]]; then
  cp "$video" "$BROWSER_SMOKE_PREVIEW"
fi
