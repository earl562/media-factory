import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Hono } from "hono"
import { z } from "zod"
import {
  MediaError,
  MediaIdSchema,
  RenderInputSchema,
  ReviewInputSchema,
  SourceInputSchema,
} from "../domain/media"
import { artifactPath, hashFile, inspectSource, rendererRevision } from "./media-files"
import type { MediaStore } from "./media-store"

export type MediaContext = { store: MediaStore; projectRoot: string; dataDir: string }

const requestJson = async (request: Request): Promise<unknown> =>
  request.json().catch(() => {
    throw new MediaError(400, "Send a valid JSON request.")
  })

export const mediaRoutes = ({ store, projectRoot, dataDir }: MediaContext) => {
  const app = new Hono()
  app.get("/", (c) => c.json(store.list()))
  app.get("/jobs/:id/video", async (c) => {
    const id = MediaIdSchema.parse(c.req.param("id"))
    const artifact = store.findArtifact(id)
    if (!artifact) throw new MediaError(404, "This job has no completed video.")
    const path = artifactPath(dataDir, artifact.attemptId)
    const file = Bun.file(path)
    if (!(await file.exists())) throw new MediaError(404, "The rendered video is missing.")
    if ((await hashFile(path)) !== artifact.sha256) {
      throw new MediaError(409, "The rendered video changed. Create a new render.")
    }
    return new Response(file, {
      headers: {
        "Content-Type": "video/mp4",
        "Cache-Control": "no-store",
        "X-Artifact-SHA256": artifact.sha256,
      },
    })
  })
  app.get("/jobs/:id/feedback", (c) =>
    c.json(store.listFeedback(MediaIdSchema.parse(c.req.param("id")))),
  )
  app.post("/jobs/:id/feedback", async (c) => {
    const id = MediaIdSchema.parse(c.req.param("id"))
    const input = z
      .strictObject({
        artifactSha256: z.string().regex(/^[a-f0-9]{64}$/u),
        note: z.string().trim().min(1).max(2000),
      })
      .parse(await requestJson(c.req.raw))
    const artifact = store.findArtifact(id)
    if (!artifact) throw new MediaError(404, "This job has no completed video.")
    if (artifact.sha256 !== input.artifactSha256) {
      throw new MediaError(409, "Reload the current video before giving feedback.")
    }
    return c.json(store.addFeedback(id, artifact.sha256, input.note), 201)
  })
  app.get("/jobs/:id/review", (c) => {
    const id = MediaIdSchema.parse(c.req.param("id"))
    return c.json({ review: store.latestReview(id), feedback: store.listFeedback(id) })
  })
  app.post("/jobs/:id/review", async (c) => {
    const id = MediaIdSchema.parse(c.req.param("id"))
    const input = ReviewInputSchema.parse(await requestJson(c.req.raw))
    const artifact = store.findArtifact(id)
    if (!artifact) throw new MediaError(404, "This job has no completed video.")
    const review = store.addReview(id, {
      artifactSha256: input.artifactSha256,
      decision: input.decision,
      hook: input.hook,
      caption: input.caption,
      destinations: [...new Set(input.destinations)],
      note: input.note ?? null,
      reviewer: input.reviewer,
    })
    return c.json(review, 201)
  })
  app.get("/jobs/:id/package", async (c) => {
    const id = MediaIdSchema.parse(c.req.param("id"))
    const review = store.latestReview(id)
    if (review?.decision !== "approved") {
      throw new MediaError(409, "Approve the current video and metadata before exporting.")
    }
    const artifact = store.findArtifact(id)
    const job = store.list().jobs.find((item) => item.id === id)
    if (!artifact || !job || artifact.sha256 !== review.artifactSha256) {
      throw new MediaError(409, "The approved render is stale. Review the current version again.")
    }
    const videoPath = artifactPath(dataDir, artifact.attemptId)
    if ((await hashFile(videoPath)) !== review.artifactSha256) {
      throw new MediaError(409, "The approved video changed. Render and review a new version.")
    }
    const packageDir = join(dataDir, "packages")
    await mkdir(packageDir, { recursive: true, mode: 0o700 })
    const output = join(packageDir, `${id}-${review.id}.zip`)
    const temp = await mkdtemp(join(packageDir, ".package-"))
    try {
      const metadata = {
        jobId: id,
        sourceId: job.sourceId,
        sourceWindow: { startSeconds: job.startSeconds, endSeconds: job.endSeconds },
        artifactSha256: artifact.sha256,
        revisionSha256: review.revisionSha256,
        mediaFile: "clip.mp4",
        hook: review.hook,
        caption: review.caption,
        destinations: review.destinations,
        decision: review.decision,
        reviewer: review.reviewer,
        approvedAt: review.createdAt,
      }
      await writeFile(join(temp, "metadata.json"), JSON.stringify(metadata, null, 2), {
        mode: 0o600,
      })
      const proc = Bun.spawn(["zip", "-q", "-j", output, videoPath, join(temp, "metadata.json")], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
        timeout: 30_000,
      })
      const [stderr, exit] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
      if (exit !== 0)
        throw new MediaError(503, `Could not create the reviewed package: ${stderr.slice(0, 300)}`)
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
    if (store.latestReview(id)?.id !== review.id) {
      throw new MediaError(409, "The review changed during export. Reload the current decision.")
    }
    return new Response(Bun.file(output), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${id}-reviewed.zip"`,
        "Cache-Control": "no-store",
      },
    })
  })
  app.post("/sources", async (c) => {
    const { fileName } = SourceInputSchema.parse(await requestJson(c.req.raw))
    return c.json(
      store.saveSource(await inspectSource(projectRoot, fileName, "local_recording")),
      201,
    )
  })
  app.post("/sources/fixture", async (c) =>
    c.json(store.saveSource(await inspectSource(projectRoot, "sample_input.mp4", "fixture")), 201),
  )
  app.post("/jobs", async (c) => {
    const input = RenderInputSchema.parse(await requestJson(c.req.raw))
    return c.json(store.queue(input, rendererRevision()), 201)
  })
  app.post("/jobs/:id/retry", (c) => {
    const job = store.retry(MediaIdSchema.parse(c.req.param("id")))
    if (!job) throw new MediaError(404, "Render job does not exist.")
    if (job.status !== "queued") throw new MediaError(409, "This job cannot be retried.")
    return c.json(job)
  })
  return app
}
