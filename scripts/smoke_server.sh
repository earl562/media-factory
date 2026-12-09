#!/usr/bin/env bash
set -eu
work=$(mktemp -d)
export MEDIA_FACTORY_DATA_DIR="$work/data"
export PORT=39381
base="http://127.0.0.1:$PORT/api/media"
bun run start >"$work/server.log" 2>&1 &
server=$!
cleanup() {
  kill "$server" 2>/dev/null || true
  wait "$server" || true
  cat "$work/server.log"
  rm -rf "$work"
}
trap cleanup EXIT
for _ in {1..30}; do
  kill -0 "$server"
  if curl -fsS "$base" >/dev/null 2>&1; then break; fi
  sleep 1
done
source_id=$(curl -fsS -X POST "$base/sources/fixture" | jq -er .id)
job=$(curl -fsS -H 'Content-Type: application/json' -d "{\"sourceId\":\"$source_id\",\"startSeconds\":0,\"endSeconds\":2,\"hook\":\"Smoke test\",\"caption\":\"\"}" "$base/jobs" | jq -er .id)
for _ in {1..150}; do
  status=$(curl -fsS "$base" | jq -er --arg job "$job" '.jobs[] | select(.id==$job) | .status')
  case "$status" in
    succeeded) break ;;
    failed) curl -fsS "$base"; exit 1 ;;
  esac
  sleep 1
done
curl -fsS "$base/jobs/$job/video" -o "$work/result.mp4"
ffprobe -v error -show_entries stream=codec_name,width,height -of json "$work/result.mp4" |
  jq -e 'any(.streams[]; .codec_name=="h264" and .width==1080 and .height==1920) and any(.streams[]; .codec_name=="aac")'
