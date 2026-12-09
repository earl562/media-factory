import { mkdir, rm, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import {
  artifactPath,
  hashFile,
  probeMp4,
  rendererRevision,
  rendererScript,
  resolveSourcePath,
} from "./media-files"
import type { MediaContext } from "./media-routes"
import { processingAllowed } from "./processing-permission"

export const renderNext = async ({ store, dataDir, projectRoot }: MediaContext) => {
  const job = store.claim()
  if (!job) return false

  const output = artifactPath(dataDir, job.leaseId)
  let hasAttemptDirectory = false
  try {
    const source = store.findSource(job.sourceId)
    if (!source || !processingAllowed(dataDir, source)) {
      throw new Error("Local editing permission is missing or has been revoked.")
    }
    if (rendererRevision() !== job.rendererRevision) {
      throw new Error("The renderer changed after this job was queued. Queue the clip again.")
    }
    const input = await resolveSourcePath(projectRoot, source.fileName, source.origin)
    if ((await hashFile(input)) !== source.sha256) {
      throw new Error("The source video changed. Register the current file again.")
    }

    const attemptDirectory = dirname(output)
    await mkdir(dirname(attemptDirectory), { recursive: true, mode: 0o700 })
    await mkdir(attemptDirectory, { mode: 0o700 })
    hasAttemptDirectory = true
    const duration = job.endSeconds - job.startSeconds
    const process = Bun.spawn(
      [
        "python3",
        rendererScript,
        "--input",
        input,
        "--output",
        output,
        "--streamer",
        source.origin === "fixture" ? "fixture" : "local",
        `--hook=${job.hook}`,
        `--caption=${job.caption}`,
        "--start",
        String(job.startSeconds),
        "--duration",
        String(duration),
        "--ffmpeg-timeout",
        "120",
      ],
      {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
        timeout: 135_000,
        maxBuffer: 512 * 1024,
      },
    )
    const [stderr, exit] = await Promise.all([new Response(process.stderr).text(), process.exited])
    if (exit !== 0) {
      await writeFile(`${attemptDirectory}/render.log`, stderr.slice(-16_384))
      throw new Error("Rendering failed. Check Python, Pillow and FFmpeg, then retry.")
    }
    const probe = await probeMp4(output)
    if (
      probe.width !== 1080 ||
      probe.height !== 1920 ||
      probe.videoCodec !== "h264" ||
      probe.audioCodec !== "aac" ||
      Math.abs(probe.durationSeconds - duration) > 0.25
    ) {
      throw new Error("The rendered file failed the video, audio or duration check.")
    }
    const sha256 = await hashFile(output)
    if ((await hashFile(input)) !== source.sha256) {
      throw new Error("The source changed during rendering. Register the current file again.")
    }
    if (!processingAllowed(dataDir, source))
      throw new Error("Local editing permission was revoked.")
    if (!store.complete(job, sha256, probe.durationSeconds)) {
      throw new Error("The render lease expired before completion.")
    }
  } catch (error) {
    if (hasAttemptDirectory) {
      // Keep the bounded diagnostic log and discard this attempt's partial output.
      await Promise.allSettled([
        rm(output, { force: true }),
        rm(output.replace(/\.mp4$/u, ".txt"), { force: true }),
      ])
    }
    store.fail(job, error instanceof Error ? error.message.slice(0, 300) : "Render failed.")
  }
  return true
}
