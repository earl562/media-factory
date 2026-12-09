import { constants } from "node:fs"
import {
  copyFile,
  link,
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { openLocalMedia } from "./server/media-context"
import { artifactPath, inspectSource, rendererRevision } from "./server/media-files"
import { renderNext } from "./server/media-worker"
import { installProcessingPermission } from "./server/processing-permission"

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    session: { type: "string" },
    channel: { type: "string" },
    seconds: { type: "string" },
    basis: { type: "string" },
    evidence: { type: "string" },
  },
})
const slug = z
  .string()
  .regex(/^[a-z0-9_-]{1,100}$/)
  .parse(values.channel)
const seconds = z.coerce.number().int().min(2).max(60).parse(values.seconds)
const basis = z.enum(["owned", "creator_authorized"]).parse(values.basis)
const evidence = z.string().trim().min(1).max(500).parse(values.evidence)
const session = await realpath(resolve(z.string().parse(values.session)))
const sessionId = z.uuid().parse(basename(session))
const media = openLocalMedia()
if (dirname(session) !== (await realpath(join(media.dataDir, "sessions"))))
  throw Error("Unknown capture session")
const events = join(session, "events"),
  receipts = join(session, "queued")
const recordings = join(media.projectRoot, "recordings")
for (const dir of [events, receipts, recordings]) await mkdir(dir, { recursive: true })
const manifestSchema = z.object({
  slug: z.literal(slug),
  reason: z.string().min(1),
  postSeconds: z.number().nonnegative().optional(),
})
const receiptSchema = z.object({ sourceId: z.uuid(), jobId: z.uuid() })
type Receipt = z.infer<typeof receiptSchema>

async function importEvent(name: string): Promise<Receipt> {
  const receipt = join(receipts, name)
  if (await Bun.file(receipt).exists()) return receiptSchema.parse(await Bun.file(receipt).json())
  const manifest = join(events, name)
  if (!(await lstat(manifest)).isFile()) throw Error("Expected regular event manifest")
  const { postSeconds = 0 } = manifestSchema.parse(await Bun.file(manifest).json())
  const stem = name.slice(0, -5)
  const original = join(events, `${stem}.mp4`)
  if (!(await lstat(original)).isFile()) throw Error("Expected regular event recording")
  const fileName = `${sessionId}-${stem}.mp4`
  const dest = join(recordings, fileName)
  try {
    await link(original, dest)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === "EXDEV") {
      const tmp = `${dest}.${crypto.randomUUID()}.tmp`
      try {
        await copyFile(original, tmp, constants.COPYFILE_EXCL)
        await rename(tmp, dest)
      } finally {
        await rm(tmp, { force: true })
      }
    } else if (code !== "EEXIST") throw err
  }
  const inspected = await inspectSource(media.projectRoot, fileName, "local_recording")
  const source = media.store.saveSource(inspected)
  if (!source) throw Error("Could not register the event recording")
  if (source.id === inspected.id) {
    installProcessingPermission(media.dataDir, source, {
      sourceId: source.id,
      sha256: source.sha256,
      scope: "local_edit",
      basis,
      evidence,
    })
  }
  // Keep the trigger and some aftermath even when the rewind buffer exceeds the requested length.
  const duration = source.durationSeconds
  const endSeconds = Math.min(duration, Math.max(seconds, duration - postSeconds + seconds / 2))
  const job = media.store.queue(
    {
      sourceId: source.id,
      startSeconds: Math.max(0, endSeconds - seconds),
      endSeconds,
      hook: slug,
      caption: "",
    },
    rendererRevision(),
  )
  if (!job) throw Error("Could not queue the event")
  const result = { sourceId: source.id, jobId: job.id }
  const temp = `${receipt}.${crypto.randomUUID()}.tmp`
  await writeFile(temp, JSON.stringify(result), { mode: 0o600 })
  await rename(temp, receipt)
  return result
}

const seen = new Set<string>()
const pending = new Map<string, Receipt>()
let failed = false
try {
  while (true) {
    // Read completion first so the last directory scan includes all finalized events.
    const done = await Bun.file(join(session, "capture.done")).exists()
    for (const name of await readdir(events)) {
      if (!name.startsWith(`${slug}_`) || !/^[\w-]+_event\.json$/.test(name) || seen.has(name))
        continue
      seen.add(name)
      try {
        const receipt = await importEvent(name)
        pending.set(receipt.jobId, receipt)
      } catch (error) {
        failed = true
        console.error(`Unable to queue ${name}:`, error)
      }
    }
    if (pending.size) {
      await renderNext(media)
      const jobs = media.store.list().jobs
      for (const [id, receipt] of pending) {
        const artifact = media.store.findArtifact(id)
        if (artifact) {
          console.log(
            JSON.stringify({ ...receipt, video: artifactPath(media.dataDir, artifact.attemptId) }),
          )
          pending.delete(id)
        } else if (jobs.find((job) => job.id === id)?.status === "failed") {
          console.error(`Edit failed for ${id}. See the workspace for details.`)
          failed = true
          pending.delete(id)
        }
      }
    }
    if (done && !pending.size) break
    await Bun.sleep(500)
  }
} finally {
  media.store.close()
}
if (failed) process.exitCode = 1
