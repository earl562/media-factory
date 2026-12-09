import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createApp } from "../src/server/app"
import { openMediaStore } from "../src/server/media-store"

const jsonPost = (app: ReturnType<typeof createApp>, path: string, body: unknown) =>
  app.request(path, {
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  })

test("review approval is bound to an immutable render and exports that video with metadata", async () => {
  const root = mkdtempSync(join(tmpdir(), "media-review-"))
  const dataDir = join(root, "data")
  mkdirSync(dataDir)
  const store = openMediaStore(join(dataDir, "media.sqlite"))
  try {
    const source = store.saveSource({
      id: crypto.randomUUID(),
      fileName: "fixture.mp4",
      origin: "fixture",
      permissionStatus: "fixture_only",
      sha256: "source-hash",
      durationSeconds: 10,
      createdAt: new Date().toISOString(),
    })
    if (!source) throw new Error("Fixture source was not saved")
    const job = store.queue(
      { sourceId: source.id, startSeconds: 1, endSeconds: 4, hook: "Original", caption: "Caption" },
      "renderer-v1",
    )
    if (!job) throw new Error("Render job was not queued")
    const claimed = store.claim()
    if (!claimed) throw new Error("Render job was not claimed")
    const output = Buffer.from("synthetic rendered media bytes")
    const { createHash } = await import("node:crypto")
    const artifactSha256 = createHash("sha256").update(output).digest("hex")
    const attemptDir = join(dataDir, "renders", claimed.leaseId)
    mkdirSync(attemptDir, { recursive: true })
    writeFileSync(join(attemptDir, "clip.mp4"), output)
    expect(store.complete(claimed, artifactSha256, 3)).toBe(true)
    const app = createApp({ dataDir, projectRoot: root, store })
    const videoHead = await app.request(`/api/media/jobs/${job.id}/video`, { method: "HEAD" })
    expect(videoHead.status).toBe(200)
    expect(videoHead.headers.get("X-Artifact-SHA256")).toBe(artifactSha256)

    const approval = await jsonPost(app, `/api/media/jobs/${job.id}/review`, {
      artifactSha256,
      decision: "approved",
      hook: "Approved hook",
      caption: "Approved caption",
      destinations: ["youtube_shorts", "tiktok"],
      reviewer: "Earl Perry",
    })
    expect(approval.status).toBe(201)
    const response = await app.request(`/api/media/jobs/${job.id}/package`)
    expect(response.status).toBe(200)
    const archive = Buffer.from(await response.arrayBuffer())
    expect(archive.subarray(0, 2).toString()).toBe("PK")
    const zipPath = join(dataDir, "export.zip")
    writeFileSync(zipPath, archive)
    const metadataResult = spawnSync("unzip", ["-p", zipPath, "metadata.json"], {
      encoding: "utf8",
    })
    expect(metadataResult.status).toBe(0)
    const metadata = JSON.parse(metadataResult.stdout)
    expect(metadata.hook).toBe("Approved hook")
    expect(metadata.destinations).toEqual(["youtube_shorts", "tiktok"])
    const mediaResult = spawnSync("unzip", ["-p", zipPath, "clip.mp4"])
    expect(mediaResult.status).toBe(0)
    expect(mediaResult.stdout).toEqual(output)

    const pendingExport = app.request(`/api/media/jobs/${job.id}/package`)
    const changed = await jsonPost(app, `/api/media/jobs/${job.id}/review`, {
      artifactSha256,
      decision: "changes_requested",
      hook: "New hook",
      caption: "New caption",
      destinations: ["youtube_shorts"],
      note: "Shorten the opening",
      reviewer: "Earl Perry",
    })
    expect(changed.status).toBe(201)
    expect((await pendingExport).status).toBe(409)
    expect(store.list().reviews[0]?.decision).toBe("changes_requested")
    expect((await app.request(`/api/media/jobs/${job.id}/package`)).status).toBe(409)
    expect((await app.request(`/api/media/jobs/${job.id}/review`)).status).toBe(200)
  } finally {
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test("review rejects a stale artifact hash and unknown reviewer", async () => {
  const root = mkdtempSync(join(tmpdir(), "media-review-invalid-"))
  const store = openMediaStore(join(root, "media.sqlite"))
  try {
    const app = createApp({ dataDir: root, projectRoot: root, store })
    const stale = await jsonPost(app, `/api/media/jobs/${crypto.randomUUID()}/review`, {
      artifactSha256: "0".repeat(64),
      decision: "approved",
      hook: "Hook",
      caption: "Caption",
      destinations: ["tiktok"],
      reviewer: "Someone else",
    })
    expect(stale.status).toBe(400)
  } finally {
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})
