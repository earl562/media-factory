import { expect, test } from "bun:test"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createApp } from "../src/server/app"
import { openMediaStore } from "../src/server/media-store"

const post = (app: ReturnType<typeof createApp>, path: string, body: unknown) =>
  app.request(path, {
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  })

test("reopens durable jobs and keeps prototype records out of the media queue", async () => {
  const root = mkdtempSync(join(tmpdir(), "media-api-"))
  const dataDir = join(root, "data")
  const database = join(dataDir, "media.sqlite")
  mkdirSync(dataDir)
  mkdirSync(join(root, "recordings"))
  mkdirSync(join(root, "samples"))
  const fixture = join(root, "samples", "sample_input.mp4")
  copyFileSync(resolve("tests/fixtures/test-source.mp4"), fixture)
  copyFileSync(fixture, join(root, "recordings", "creator.mp4"))
  symlinkSync(fixture, join(root, "recordings", "outside.mp4"))
  try {
    const store = openMediaStore(database)
    try {
      const app = createApp({ dataDir, projectRoot: root, store })
      const sample = await app.request("/api/sample-scan", { method: "POST" })
      const demo = await sample.json()
      const input = { startSeconds: 0, endSeconds: 2, hook: "Render test", caption: "" }
      expect(
        (await post(app, "/api/media/jobs", { ...input, sourceId: demo.candidate.id })).status,
      ).toBe(400)
      expect((await post(app, "/api/media/sources", { fileName: "outside.mp4" })).status).toBe(400)
      const imported = await post(app, "/api/media/sources", { fileName: "creator.mp4" })
      expect(imported.status).toBe(201)
      const real = await imported.json()
      expect(real.permissionStatus).toBe("pending")
      expect((await post(app, "/api/media/jobs", { ...input, sourceId: real.id })).status).toBe(409)

      const response = await app.request("/api/media/sources/fixture", { method: "POST" })
      expect(response.status).toBe(201)
      const source = await response.json()
      expect(source.origin).toBe("fixture")
      expect(
        (await post(app, "/api/media/jobs", { ...input, sourceId: crypto.randomUUID() })).status,
      ).toBe(404)
      expect(
        (await post(app, "/api/media/jobs", { ...input, sourceId: source.id, endSeconds: 99 }))
          .status,
      ).toBe(400)
      const first = await post(app, "/api/media/jobs", { ...input, sourceId: source.id })
      const duplicate = await post(app, "/api/media/jobs", { ...input, sourceId: source.id })
      expect(first.status).toBe(201)
      expect((await duplicate.json()).id).toBe((await first.json()).id)
    } finally {
      store.close()
    }
    const reopened = openMediaStore(database)
    try {
      const app = createApp({ dataDir, projectRoot: root, store: reopened })
      const state = await (await app.request("/api/media")).json()
      expect(state.sources).toHaveLength(2)
      expect(state.jobs).toHaveLength(1)
      expect(state.jobs[0].status).toBe("queued")
      expect(state.jobs[0].attempts).toBe(0)
    } finally {
      reopened.close()
    }
  } finally {
    rmSync(root, { force: true, recursive: true })
  }
})
