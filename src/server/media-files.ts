import { createHash } from "node:crypto"
import { createReadStream, readFileSync } from "node:fs"
import { realpath, stat } from "node:fs/promises"
import { basename, dirname, extname, join, resolve } from "node:path"
import { z } from "zod"
import { MediaError, type MediaSource } from "../domain/media"

const fixtureSha256 = "db6d11be894bd367e09c3e3bcc5d21167044f1351d924ef089af75252f059b5a"
export const mediaProjectRoot = resolve(import.meta.dir, "../..")
export const rendererScript = join(mediaProjectRoot, "scripts/render_clip.py")
export const rendererRevision = () =>
  createHash("sha256")
    .update(readFileSync(rendererScript))
    .update(readFileSync(join(mediaProjectRoot, "streamer_profiles.json")))
    .digest("hex")

const ProbeSchema = z.object({
  streams: z.array(
    z.object({
      codec_type: z.string(),
      codec_name: z.string().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
    }),
  ),
  format: z.object({ duration: z.string() }),
})

export const probeMp4 = async (file: string) => {
  let process: ReturnType<typeof Bun.spawn<"ignore", "pipe", "pipe">>
  try {
    process = Bun.spawn(
      [
        "ffprobe",
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-f",
        "mov",
        "-show_entries",
        "stream=codec_type,codec_name,width,height:format=duration",
        "-of",
        "json",
        file,
      ],
      { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 15_000, maxBuffer: 256 * 1024 },
    )
  } catch {
    throw new MediaError(503, "FFprobe is required. Install FFmpeg and restart Media Factory.")
  }
  const [output, , exit] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ])
  if (exit !== 0) throw new MediaError(400, "The file could not be read as an MP4 video.")
  const probe = ProbeSchema.safeParse(JSON.parse(output))
  if (!probe.success) throw new MediaError(400, "The MP4 does not have readable video metadata.")
  const durationSeconds = Number(probe.data.format.duration)
  const video = probe.data.streams.find((stream) => stream.codec_type === "video")
  const audio = probe.data.streams.find((stream) => stream.codec_type === "audio")
  if (!video || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new MediaError(400, "The MP4 needs a video stream and a usable duration.")
  }
  return {
    durationSeconds,
    videoCodec: video.codec_name,
    audioCodec: audio?.codec_name,
    width: video.width,
    height: video.height,
  }
}

export const hashFile = async (file: string) => {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest("hex")
}

export const resolveSourcePath = async (
  projectRoot: string,
  fileName: string,
  origin: MediaSource["origin"],
) => {
  if (basename(fileName) !== fileName || extname(fileName).toLowerCase() !== ".mp4") {
    throw new MediaError(400, "Enter the name of an MP4 file inside the recordings folder.")
  }
  const directory = join(
    await realpath(projectRoot),
    origin === "fixture" ? "samples" : "recordings",
  )
  const path = await realpath(join(directory, fileName)).catch(() => {
    throw new MediaError(404, "The source file could not be found.")
  })
  if (dirname(path) !== directory || !(await stat(path)).isFile()) {
    throw new MediaError(400, "The video must be a file inside its source folder.")
  }
  return path
}

export const inspectSource = async (
  projectRoot: string,
  fileName: string,
  origin: MediaSource["origin"],
): Promise<MediaSource> => {
  const path = await resolveSourcePath(projectRoot, fileName, origin)
  const before = await stat(path)
  const sha256 = await hashFile(path)
  if (
    origin === "fixture" &&
    ![fixtureSha256, "db31e5f96e604bb6e66dbdc4ba83c68448d3a5007ada42531d6384affcb09eae"].includes(
      sha256,
    )
  ) {
    throw new MediaError(409, "The bundled test video has changed. Restore the original fixture.")
  }
  const { durationSeconds } = await probeMp4(path)
  const after = await stat(path)
  if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino) {
    throw new MediaError(
      409,
      "The source changed during inspection. Wait for the recording to finish.",
    )
  }
  return {
    id: crypto.randomUUID(),
    fileName,
    origin,
    sha256,
    durationSeconds,
    permissionStatus: origin === "fixture" ? "fixture_only" : "pending",
    createdAt: new Date().toISOString(),
  }
}

export const artifactPath = (dataDir: string, attemptId: string) =>
  join(dataDir, "renders", attemptId, "clip.mp4")
