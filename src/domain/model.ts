import { z } from "zod"

export const PermissionStatus = {
  blocked: "blocked",
  granted: "granted",
  pending: "pending",
} as const

export type PermissionStatus = (typeof PermissionStatus)[keyof typeof PermissionStatus]

export const StreamSignal = {
  chatSpike: "chat_spike",
  manualMark: "manual_mark",
  streamEvent: "stream_event",
} as const

export type StreamSignal = (typeof StreamSignal)[keyof typeof StreamSignal]

export const ChannelIdSchema = z
  .string()
  .regex(/^chan_[a-z0-9_-]+_\d+$/u)
  .brand<"ChannelId">()
export type ChannelId = z.infer<typeof ChannelIdSchema>

export const CandidateIdSchema = z
  .string()
  .regex(/^cand_\d+$/u)
  .brand<"CandidateId">()
export type CandidateId = z.infer<typeof CandidateIdSchema>

export const ClipIdSchema = z
  .string()
  .regex(/^clip_\d+$/u)
  .brand<"ClipId">()
export type ClipId = z.infer<typeof ClipIdSchema>

export const ChannelSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9_-]{1,24}$/u)
  .brand<"ChannelSlug">()
export type ChannelSlug = z.infer<typeof ChannelSlugSchema>

export const HashtagSchema = z.string().regex(/^#[a-zA-Z0-9_]{2,32}$/u)

export const AddChannelInputSchema = z.object({
  displayName: z.string().trim().min(1).max(48),
  input: z.string().trim().min(1).max(120),
})
export type AddChannelInput = z.infer<typeof AddChannelInputSchema>

export const PermissionInputSchema = z.object({
  channelId: ChannelIdSchema,
  note: z.string().trim().min(1).max(160),
})
export type PermissionInput = z.infer<typeof PermissionInputSchema>

export const StreamStatusInputSchema = z.object({
  channelId: ChannelIdSchema,
  isLive: z.boolean(),
  viewerCount: z.number().int().min(0).max(1_000_000),
})
export type StreamStatusInput = z.infer<typeof StreamStatusInputSchema>

export const CandidateInputSchema = z.object({
  channelId: ChannelIdSchema,
  quote: z.string().trim().min(1).max(140),
  signal: z.enum([StreamSignal.chatSpike, StreamSignal.manualMark, StreamSignal.streamEvent]),
  title: z.string().trim().min(1).max(80),
  windowEndSeconds: z.number().int().positive(),
  windowStartSeconds: z.number().int().nonnegative(),
})
export type CandidateInput = z.infer<typeof CandidateInputSchema>

export const ClipDraftInputSchema = z.object({
  candidateId: CandidateIdSchema,
  caption: z.string().trim().min(1).max(90),
  hashtags: z.array(HashtagSchema).min(1).max(5),
  hook: z.string().trim().min(1).max(80),
})
export type ClipDraftInput = z.infer<typeof ClipDraftInputSchema>

export type Channel = {
  readonly displayName: string
  readonly id: ChannelId
  readonly isLive: boolean
  readonly permissionNote?: string
  readonly permissionStatus: PermissionStatus
  readonly slug: ChannelSlug
  readonly viewerCount: number
}

export type Candidate = {
  readonly channelId: ChannelId
  readonly id: CandidateId
  readonly quote: string
  readonly score: number
  readonly signal: StreamSignal
  readonly title: string
  readonly windowEndSeconds: number
  readonly windowStartSeconds: number
}

export type ClipDraft = {
  readonly aspectRatio: "9:16"
  readonly candidateId: CandidateId
  readonly caption: string
  readonly channelId: ChannelId
  readonly ffmpegCommand: string
  readonly hashtags: readonly string[]
  readonly hook: string
  readonly id: ClipId
  readonly outputPath: string
  readonly safeToPublish: boolean
}

export type AppState = {
  readonly candidates: readonly Candidate[]
  readonly channels: readonly Channel[]
  readonly clips: readonly ClipDraft[]
}

export type ClipDraftResult =
  | { readonly kind: "blocked"; readonly reason: string }
  | { readonly kind: "created"; readonly clip: ClipDraft; readonly state: AppState }

export const assertNever = (value: never): never => {
  throw new Error(`Unhandled variant: ${JSON.stringify(value)}`)
}
