import { mkdir, mkdtemp, rename, rm } from "node:fs/promises"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { openLocalMedia } from "./server/media-context"
import { artifactPath, inspectSource, rendererRevision } from "./server/media-files"
import { renderNext } from "./server/media-worker"
import { installProcessingPermission } from "./server/processing-permission"

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    url: { type: "string" },
    seconds: { type: "string", default: "30" },
    basis: { type: "string" },
    evidence: { type: "string" },
    once: { type: "boolean" },
  },
})
const url = new URL(z.string().parse(values.url))
const local = ["127.0.0.1", "localhost"].includes(url.hostname)
if (
  !(local && url.protocol === "http:") &&
  !(url.protocol === "https:" && ["kick.com", "www.kick.com"].includes(url.hostname))
) {
  throw new Error("Use a Kick page URL or a local HTTP test player.")
}
const seconds = z.coerce.number().int().min(2).max(60).parse(values.seconds)
const basis = z.enum(["owned", "creator_authorized"]).parse(values.basis)
const evidence = z.string().trim().min(1).max(500).parse(values.evidence)
const media = openLocalMedia()
const recordings = join(media.projectRoot, "recordings")
await mkdir(recordings, { recursive: true })
let stopping = false
let child: ReturnType<typeof Bun.spawn> | undefined
function stop() {
  stopping = true
  child?.kill()
}
process.once("SIGINT", stop)
process.once("SIGTERM", stop)

async function run(args: string[], timeout: number) {
  const proc = Bun.spawn(args, { stdout: "inherit", stderr: "inherit", timeout })
  child = proc
  try {
    if ((await proc.exited) !== 0) throw new Error(`${args[0]} failed`)
  } finally {
    child = undefined
  }
}

async function captureAndEdit() {
  if (!local && (Bun.env["KICK_APP_ACCESS_TOKEN"] || Bun.env["KICK_ACCESS_TOKEN"])) {
    const slug = url.pathname.replace(/^\/|\/$/gu, "")
    await run(["python3", join(media.projectRoot, "scripts/kick_status.py"), slug], 20_000)
    if (stopping) return
  }
  const temp = await mkdtemp(join(recordings, ".capture-"))
  const fileName = `browser-${crypto.randomUUID()}.mp4`
  try {
    const raw = join(temp, "capture.webm")
    await run(
      [
        "node",
        join(media.projectRoot, "scripts/browser_capture.mjs"),
        url.href,
        raw,
        String(seconds),
      ],
      (seconds + 120) * 1000,
    )
    await run(
      [
        "ffmpeg",
        "-v",
        "error",
        "-i",
        raw,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        join(temp, "source.mp4"),
      ],
      120_000,
    )
    await rename(join(temp, "source.mp4"), join(recordings, fileName))
  } finally {
    await rm(temp, { force: true, recursive: true })
  }
  const source = media.store.saveSource(
    await inspectSource(media.projectRoot, fileName, "local_recording"),
  )
  if (!source) throw new Error("Could not register browser recording")
  installProcessingPermission(media.dataDir, source, {
    sourceId: source.id,
    sha256: source.sha256,
    basis,
    evidence,
    scope: "local_edit",
  })
  const job = media.store.queue(
    {
      sourceId: source.id,
      startSeconds: 0,
      endSeconds: Math.min(seconds, source.durationSeconds),
      hook: url.pathname.split("/").filter(Boolean)[0]?.slice(0, 80) || "Stream highlight",
      caption: "",
    },
    rendererRevision(),
  )
  if (!job) throw new Error("Could not queue recording")
  while (!stopping) {
    const state = media.store.list().jobs.find((item) => item.id === job.id)
    if (state?.status === "failed") throw new Error(state.error || "Render failed")
    const artifact = media.store.findArtifact(job.id)
    if (artifact) {
      console.log(
        JSON.stringify({
          sourceId: source.id,
          jobId: job.id,
          video: artifactPath(media.dataDir, artifact.attemptId),
        }),
      )
      return
    }
    if (!(await renderNext(media))) await Bun.sleep(500)
  }
}
try {
  do {
    try {
      await captureAndEdit()
    } catch (error) {
      if (stopping) break
      if (values.once) throw error
      console.error(error)
      for (let i = 0; i < 30 && !stopping; i++) await Bun.sleep(1000)
    }
  } while (!values.once && !stopping)
} finally {
  media.store.close()
}
