import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openMediaStore } from "../src/server/media-store"
import { installProcessingPermission, processingAllowed } from "../src/server/processing-permission"

test("local edit permission binds a recording hash and is revocable before processing", () => {
  const dir = mkdtempSync(join(tmpdir(), "processing-permission-"))
  const store = openMediaStore(":memory:", dir)
  try {
    const source = store.saveSource({
      id: crypto.randomUUID(),
      origin: "local_recording",
      permissionStatus: "pending",
      fileName: "owned.mp4",
      sha256: "a".repeat(64),
      durationSeconds: 5,
      createdAt: new Date().toISOString(),
    })
    if (!source) throw new Error("Source missing")
    const input = {
      sourceId: source.id,
      startSeconds: 0,
      endSeconds: 2,
      hook: "Local edit",
      caption: "",
    }
    const grant = {
      sourceId: source.id,
      sha256: source.sha256,
      scope: "local_edit",
      basis: "owned",
      evidence: "Unit test generated this example",
    }
    expect(() => store.queue(input, "r1")).toThrow()
    expect(() => installProcessingPermission(dir, source, { ...grant, scope: "publish" })).toThrow()
    installProcessingPermission(dir, source, grant)
    expect(store.queue(input, "r1")?.status).toBe("queued")
    expect(processingAllowed(dir, { ...source, sha256: "b".repeat(64) })).toBe(false)
    rmSync(join(dir, "permissions", `${source.id}.json`))
    expect(processingAllowed(dir, source)).toBe(false)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
