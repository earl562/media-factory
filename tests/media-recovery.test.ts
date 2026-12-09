import { expect, test } from "bun:test"
import { openMediaStore } from "../src/server/media-store"

test("expired render leases reject stale completion and stop retrying after three attempts", () => {
  const store = openMediaStore(":memory:")
  try {
    const source = store.saveSource({
      id: crypto.randomUUID(),
      fileName: "sample_input.mp4",
      origin: "fixture",
      permissionStatus: "fixture_only",
      sha256: "fixture",
      durationSeconds: 10,
      createdAt: new Date().toISOString(),
    })
    if (!source) throw new Error("Source was not saved")
    const job = store.queue(
      { sourceId: source.id, startSeconds: 0, endSeconds: 2, hook: "Recovery test", caption: "" },
      "renderer-v1",
    )
    if (!job) throw new Error("Job was not queued")
    const now = Date.now()
    const first = store.claim(now)
    if (!first) throw new Error("Job was not claimed")
    expect(store.claim(now)).toBeNull()
    const second = store.claim(now + 300_001)
    if (!second) throw new Error("Expired job was not reclaimed")
    expect(second.id).toBe(first.id)
    expect(second.leaseId).not.toBe(first.leaseId)
    expect(store.complete(first, "stale-output", 2)).toBe(false)
    expect(store.findArtifact(job.id)).toBeNull()
    store.fail(second, "Renderer failed")
    expect(store.retry(job.id)?.status).toBe("queued")
    const third = store.claim(now + 300_002)
    if (!third) throw new Error("Retry was not claimed")
    store.fail(third, "Renderer failed again")
    expect(store.retry(job.id)?.status).toBe("failed")
    expect(store.list().jobs[0]?.attempts).toBe(3)
  } finally {
    store.close()
  }
})
