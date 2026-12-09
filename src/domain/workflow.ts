import {
  type AddChannelInput,
  AddChannelInputSchema,
  type AppState,
  assertNever,
  type Candidate,
  CandidateIdSchema,
  type CandidateInput,
  CandidateInputSchema,
  type Channel,
  ChannelIdSchema,
  type ChannelSlug,
  ChannelSlugSchema,
  type ClipDraft,
  type ClipDraftInput,
  ClipDraftInputSchema,
  type ClipDraftResult,
  ClipIdSchema,
  type PermissionInput,
  PermissionInputSchema,
  PermissionStatus,
  StreamSignal,
  type StreamStatusInput,
  StreamStatusInputSchema,
} from "./model"

type ChannelResult = {
  readonly channel: Channel
  readonly state: AppState
}

type CandidateResult = {
  readonly candidate: Candidate
  readonly state: AppState
}

export const createInitialState = (): AppState => ({
  candidates: [],
  channels: [],
  clips: [],
})

export const normalizeChannelInput = (rawInput: string): ChannelSlug => {
  const trimmed = rawInput.trim().toLowerCase()
  const kickMatch = /kick\.com\/([^/?#]+)/u.exec(trimmed)
  const candidate = kickMatch?.[1] ?? trimmed.replace(/^@/u, "").replace(/^\/+|\/+$/gu, "")
  return ChannelSlugSchema.parse(candidate)
}

export const addChannel = (state: AppState, rawInput: AddChannelInput): ChannelResult => {
  const input = AddChannelInputSchema.parse(rawInput)
  const slug = normalizeChannelInput(input.input)
  const existing = state.channels.find((channel) => channel.slug === slug)
  if (existing !== undefined) {
    return { channel: existing, state }
  }

  const id = ChannelIdSchema.parse(`chan_${slug}_${state.channels.length + 1}`)
  const channel: Channel = {
    displayName: input.displayName,
    id,
    isLive: false,
    permissionStatus: PermissionStatus.pending,
    slug,
    viewerCount: 0,
  }
  return { channel, state: { ...state, channels: [...state.channels, channel] } }
}

export const grantPermission = (state: AppState, rawInput: PermissionInput): AppState => {
  const input = PermissionInputSchema.parse(rawInput)
  return {
    ...state,
    channels: state.channels.map((channel) =>
      channel.id === input.channelId
        ? {
            ...channel,
            permissionNote: input.note,
            permissionStatus: PermissionStatus.granted,
          }
        : channel,
    ),
  }
}

export const setStreamStatus = (state: AppState, rawInput: StreamStatusInput): AppState => {
  const input = StreamStatusInputSchema.parse(rawInput)
  return {
    ...state,
    channels: state.channels.map((channel) =>
      channel.id === input.channelId
        ? { ...channel, isLive: input.isLive, viewerCount: input.viewerCount }
        : channel,
    ),
  }
}

export const addCandidate = (state: AppState, rawInput: CandidateInput): CandidateResult => {
  const input = CandidateInputSchema.parse(rawInput)
  if (!state.channels.some((channel) => channel.id === input.channelId)) {
    throw new RangeError("Candidate channel does not exist.")
  }
  if (input.windowEndSeconds <= input.windowStartSeconds) {
    throw new RangeError("candidate end must be after start")
  }
  const id = CandidateIdSchema.parse(`cand_${state.candidates.length + 1}`)
  const candidate: Candidate = {
    ...input,
    id,
    score: scoreSignal(input.signal, input.windowEndSeconds - input.windowStartSeconds),
  }
  return { candidate, state: { ...state, candidates: [candidate, ...state.candidates] } }
}

export const createClipDraft = (state: AppState, rawInput: ClipDraftInput): ClipDraftResult => {
  const input = ClipDraftInputSchema.parse(rawInput)
  const candidate = state.candidates.find((item) => item.id === input.candidateId)
  if (candidate === undefined) {
    return { kind: "blocked", reason: "Candidate moment does not exist." }
  }
  const channel = state.channels.find((item) => item.id === candidate.channelId)
  if (channel === undefined) {
    return { kind: "blocked", reason: "Candidate channel does not exist." }
  }
  if (channel.permissionStatus !== PermissionStatus.granted) {
    return { kind: "blocked", reason: "Creator permission is required before drafting clips." }
  }

  const id = ClipIdSchema.parse(`clip_${state.clips.length + 1}`)
  const clip: ClipDraft = {
    aspectRatio: "9:16",
    candidateId: candidate.id,
    caption: input.caption,
    channelId: channel.id,
    ffmpegCommand: buildFfmpegCommand(channel.slug, candidate, id),
    hashtags: input.hashtags,
    hook: input.hook,
    id,
    outputPath: `exports/${channel.slug}-${id}.mp4`,
    safeToPublish: false,
  }
  return { kind: "created", clip, state: { ...state, clips: [clip, ...state.clips] } }
}

export const createSeedState = (): AppState => {
  const initial = createInitialState()
  const deen = addChannel(initial, {
    displayName: "Deen the Great",
    input: "deenthegreat",
  })
  const permitted = grantPermission(deen.state, {
    channelId: deen.channel.id,
    note: "Permission placeholder. Replace with written creator approval before posting.",
  })
  return setStreamStatus(permitted, {
    channelId: deen.channel.id,
    isLive: true,
    viewerCount: 18422,
  })
}

const scoreSignal = (signal: StreamSignal, durationSeconds: number): number => {
  const durationFit = durationSeconds >= 20 && durationSeconds <= 60 ? 12 : 0
  switch (signal) {
    case StreamSignal.chatSpike:
      return 82 + durationFit
    case StreamSignal.manualMark:
      return 88 + durationFit
    case StreamSignal.streamEvent:
      return 74 + durationFit
    default:
      return assertNever(signal)
  }
}

const buildFfmpegCommand = (
  slug: ChannelSlug,
  candidate: Candidate,
  clipId: ClipDraft["id"],
): string => {
  const start = candidate.windowStartSeconds
  const end = candidate.windowEndSeconds
  return `ffmpeg -ss ${start} -to ${end} -i recordings/${slug}-source.mp4 -vf "scale=1080:-2,crop=1080:1920,subtitles=captions/${clipId}.srt" -c:v libx264 -c:a aac exports/${slug}-${clipId}.mp4`
}
