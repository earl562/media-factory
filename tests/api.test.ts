import { describe, expect, test } from "bun:test"
import { createApp } from "../src/server/app"

describe("clipper API", () => {
  test("returns seeded channel state", async () => {
    const app = createApp()

    const response = await app.request("/api/state")
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.channels[0].slug).toBe("deenthegreat")
  })

  test("creates a channel and keeps permission pending", async () => {
    const app = createApp()

    const response = await app.request("/api/channels", {
      body: JSON.stringify({ displayName: "AB", input: "ab" }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    })
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.channel.permissionStatus).toBe("pending")
  })

  test("runs a sample scan and drafts from the candidate", async () => {
    const app = createApp()
    const scanResponse = await app.request("/api/sample-scan", { method: "POST" })
    const scanBody = await scanResponse.json()
    const candidateId = scanBody.candidate.id

    const draftResponse = await app.request("/api/clips", {
      body: JSON.stringify({
        candidateId,
        caption: "THE MOMENT EVERYONE MISSED",
        hashtags: ["#kickstreaming", "#shorts", "#boxing"],
        hook: "The read before the reaction",
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    })
    const draftBody = await draftResponse.json()

    expect(scanResponse.status).toBe(200)
    expect(draftResponse.status).toBe(200)
    expect(draftBody.kind).toBe("created")
    expect(draftBody.clip.ffmpegCommand).toContain("1080:1920")
  })
})
