import { constants } from "node:fs"
import { copyFile, link, mkdir, realpath, rm, stat } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { openLocalMedia } from "./server/media-context"
import { artifactPath, hashFile, probeMp4 } from "./server/media-files"
import type { MediaContext } from "./server/media-routes"

async function importFinishedEdit(media: MediaContext, input: string) {
  const original = await realpath(resolve(input))
  if (!original.endsWith(".mp4") || !(await stat(original)).isFile()) {
    throw new Error("Choose an edited MP4 file.")
  }
  const attemptId = crypto.randomUUID()
  const snapshot = artifactPath(media.dataDir, attemptId)
  await mkdir(dirname(snapshot), { recursive: true, mode: 0o700 })
  let retainSnapshot = false
  try {
    await copyFile(original, snapshot, constants.COPYFILE_EXCL)
    const { durationSeconds, width, height, videoCodec, audioCodec } = await probeMp4(snapshot)
    if (
      durationSeconds > 60 ||
      !width ||
      !height ||
      height <= width ||
      videoCodec !== "h264" ||
      audioCodec !== "aac"
    ) {
      throw new Error("Choose a portrait H.264/AAC edit of up to 60 seconds.")
    }
    const sha256 = await hashFile(snapshot)
    const fileName = `finished-${sha256}.mp4`
    const recordings = join(media.projectRoot, "recordings")
    await mkdir(recordings, { recursive: true })
    const source = join(recordings, fileName)
    try {
      try {
        await link(snapshot, source)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error
        await copyFile(snapshot, source, constants.COPYFILE_EXCL)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || (await hashFile(source)) !== sha256)
        throw error
    }
    const title = basename(original, ".mp4").replace(/[_-]/gu, " ").trim().slice(0, 80)
    const imported = media.store.importFinishedEdit(
      {
        id: crypto.randomUUID(),
        fileName,
        origin: "local_recording",
        permissionStatus: "pending",
        sha256,
        durationSeconds,
        createdAt: new Date().toISOString(),
      },
      title,
      attemptId,
    )
    retainSnapshot = imported.inserted
    console.log(
      JSON.stringify({
        file: original,
        jobId: imported.id,
        sha256,
        durationSeconds,
        imported: imported.inserted,
      }),
    )
  } finally {
    if (!retainSnapshot) await rm(dirname(snapshot), { recursive: true, force: true })
  }
}

if (!Bun.argv.slice(2).length)
  throw new Error("Usage: bun run src/import-edits.ts exports/short.mp4 ...")
const media = openLocalMedia()
try {
  for (const path of Bun.argv.slice(2)) await importFinishedEdit(media, path)
} finally {
  media.store.close()
}
