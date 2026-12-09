import { describe, expect, test } from "bun:test"
import {
  addCandidate,
  addChannel,
  createClipDraft,
  createInitialState,
  grantPermission,
  normalizeChannelInput,
  setStreamStatus,
} from "../src/domain/workflow"

describe("stream clipper workflow", () => {
  test("normalizes Kick URLs into channel slugs", () => {
    const slug = normalizeChannelInput("https://kick.com/deenthegreat")

    expect(String(slug)).toBe("deenthegreat")
  })

  test("blocks clip drafts until a channel has permission", () => {
    const initial = createInitialState()
    const { channel, state } = addChannel(initial, {
      displayName: "Deen",
      input: "deenthegreat",
    })
    const liveState = setStreamStatus(state, {
      channelId: channel.id,
      isLive: true,
      viewerCount: 18422,
    })
    const { candidate, state: candidateState } = addCandidate(liveState, {
      channelId: channel.id,
      quote: "chat wanted that replay",
      signal: "chat_spike",
      title: "Deen lands the comeback",
      windowEndSeconds: 1890,
      windowStartSeconds: 1844,
    })

    const draft = createClipDraft(candidateState, {
      candidateId: candidate.id,
      caption: "DEEN TURNED THAT ROUND AROUND",
      hashtags: ["#kickstreaming", "#boxing", "#shorts"],
      hook: "He looked done until this swing",
    })

    expect(draft.kind).toBe("blocked")
  })

  test("creates a vertical clip draft after permission is granted", () => {
    const initial = createInitialState()
    const added = addChannel(initial, { displayName: "Deen", input: "deenthegreat" })
    const permitted = grantPermission(added.state, {
      channelId: added.channel.id,
      note: "Creator approved clipping for Shorts packages.",
    })
    const live = setStreamStatus(permitted, {
      channelId: added.channel.id,
      isLive: true,
      viewerCount: 18422,
    })
    const withCandidate = addCandidate(live, {
      channelId: added.channel.id,
      quote: "clip it",
      signal: "manual_mark",
      title: "Deen catches the timing",
      windowEndSeconds: 924,
      windowStartSeconds: 886,
    })

    const draft = createClipDraft(withCandidate.state, {
      candidateId: withCandidate.candidate.id,
      caption: "THE TIMING CHANGED EVERYTHING",
      hashtags: ["#kickstreaming", "#boxing", "#shorts"],
      hook: "Watch the read before the shot",
    })

    expect(draft.kind).toBe("created")
    if (draft.kind === "created") {
      expect(draft.clip.aspectRatio).toBe("9:16")
      expect(draft.clip.ffmpegCommand).toContain("1080:1920")
      expect(draft.clip.ffmpegCommand).toContain("captions/clip_1.srt")
    }
  })
})
