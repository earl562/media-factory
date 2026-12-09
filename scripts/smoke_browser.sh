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

bun run watch --url "http://127.0.0.1:$(cat "$work/port")/" \
  --seconds 2 --basis owned --evidence 'Generated test pattern and sine wave for CI' --once |
  tee "$work/watch.log"
video=$(tail -n 1 "$work/watch.log" | jq -er 'select(.jobId and .sourceId) | .video')
ffprobe -v error -show_entries format=duration:stream=codec_name,width,height -of json "$video" |
  jq -e '(.format.duration | tonumber | . >= 1 and . <= 3) and
    any(.streams[]; .codec_name=="h264" and .width==1080 and .height==1920) and
    any(.streams[]; .codec_name=="aac")'
# The rendered clip must retain audible player audio, not just contain an AAC track.
ffmpeg -hide_banner -i "$video" -vn -af volumedetect -f null - 2>"$work/audio.log"
awk '/mean_volume:/ {found = ($5 != "-inf" && $5 + 0 > -55)} END {exit !found}' "$work/audio.log"
