import { link, mkdtemp, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { chromium } from "playwright"

async function main() {
  const [address, output, duration] = process.argv.slice(2)
  const seconds = Number(duration)
  if (!output || !Number.isInteger(seconds) || seconds < 1 || seconds > 120) {
    throw Error("Usage: node scripts/browser_capture.mjs URL output.webm seconds (1–120)")
  }
  const url = new URL(address)
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  const channel =
    url.protocol === "https:" &&
    ["kick.com", "www.kick.com"].includes(url.hostname) &&
    /^\/[a-z0-9_-]+\/?$/i.test(url.pathname)
  if (!(channel || (local && ["http:", "https:"].includes(url.protocol)))) {
    throw Error("Supply a Kick channel URL or a loopback playback fixture.")
  }

  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] })
  const deadline = setTimeout(() => void browser.close(), (seconds + 95) * 1000)
  try {
    const page = await browser.newPage()
    await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 30000 })
    const player = await page.waitForFunction(
      () => {
        const videos = Array.from(document.querySelectorAll("video"))
        const video = videos.find((item) => item.videoWidth && !item.ended && item.readyState >= 2)
        if (video?.paused) void video.play().catch(() => {})
        return video && !video.paused ? video : false
      },
      undefined,
      { timeout: 45000 },
    )
    const current = new URL(page.url())
    if ((local && current.origin !== url.origin) || (!local && (
      !["kick.com", "www.kick.com"].includes(current.hostname) ||
      current.pathname.replace(/\/$/, "") !== url.pathname.replace(/\/$/, "")
    ))) throw Error("Playback redirected away from the requested source.")
    const limit = 64 * 1024 * 1024
    const data = await player.evaluate(async (video, { seconds, limit }) => {
      const stream = video.captureStream()
      if (!stream.getAudioTracks().length || !stream.getVideoTracks().length) {
        throw Error("The player did not expose both an audio track and a video track.")
      }
      const recorder = new MediaRecorder(stream, {
        mimeType: "video/webm;codecs=vp8,opus",
        videoBitsPerSecond: 2500000,
      })
      const parts = []
      let size = 0
      const start = video.currentTime
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (recorder.state === "recording") recorder.stop()
        }, seconds * 1000)
        recorder.ondataavailable = ({ data }) => {
          size += data.size
          if (size <= limit) parts.push(data)
          else if (recorder.state === "recording") recorder.stop()
        }
        recorder.onerror = () => {
          clearTimeout(timer)
          reject(Error("Browser recording failed."))
        }
        recorder.onstop = () => {
          clearTimeout(timer)
          resolve()
        }
        recorder.start(500)
      })
      if (!size || size > limit || video.currentTime - start < seconds * 0.8) {
        throw Error("The recording was empty, too large, or playback stopped early.")
      }
      return await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result.split(",")[1])
        reader.onerror = () => reject(Error("Could not read the recorded media."))
        reader.readAsDataURL(new Blob(parts))
      })
    }, { seconds, limit })
    const bytes = Buffer.from(data, "base64")
    if (bytes.length < 4 || bytes.length > limit || bytes.readUInt32BE(0) !== 0x1a45dfa3) {
      throw Error("Browser returned an invalid WebM.")
    }
    const temp = await mkdtemp(join(dirname(output), ".browser-capture-"))
    try {
      const file = join(temp, "capture.webm")
      await writeFile(file, bytes, { mode: 0o600 })
      await link(file, output)
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  } finally {
    clearTimeout(deadline)
    await browser.close()
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
