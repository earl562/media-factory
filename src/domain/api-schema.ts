import { z } from "zod"
import {
  CandidateIdSchema,
  ChannelIdSchema,
  ChannelSlugSchema,
  ClipIdSchema,
  HashtagSchema,
  PermissionStatus,
  StreamSignal,
} from "./model"

export const ChannelSchema = z.object({
  displayName: z.string(),
  id: ChannelIdSchema,
  isLive: z.boolean(),
  permissionNote: z.string().optional(),
  permissionStatus: z.enum([
    PermissionStatus.blocked,
    PermissionStatus.granted,
    PermissionStatus.pending,
  ]),
  slug: ChannelSlugSchema,
  viewerCount: z.number().int().nonnegative(),
})

export const CandidateSchema = z.object({
  channelId: ChannelIdSchema,
  id: CandidateIdSchema,
  quote: z.string(),
  score: z.number().int(),
  signal: z.enum([StreamSignal.chatSpike, StreamSignal.manualMark, StreamSignal.streamEvent]),
  title: z.string(),
  windowEndSeconds: z.number().int().positive(),
  windowStartSeconds: z.number().int().nonnegative(),
})

export const ClipDraftSchema = z.object({
  aspectRatio: z.literal("9:16"),
  candidateId: CandidateIdSchema,
  caption: z.string(),
  channelId: ChannelIdSchema,
  ffmpegCommand: z.string(),
  hashtags: z.array(HashtagSchema),
  hook: z.string(),
  id: ClipIdSchema,
  outputPath: z.string(),
  safeToPublish: z.boolean(),
})

export const AppStateSchema = z.object({
  candidates: z.array(CandidateSchema),
  channels: z.array(ChannelSchema),
  clips: z.array(ClipDraftSchema),
})

export const ChannelResultSchema = z.object({
  channel: ChannelSchema,
  state: AppStateSchema,
})

export const CandidateResultSchema = z.object({
  candidate: CandidateSchema,
  state: AppStateSchema,
})

export const ClipDraftResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("blocked"), reason: z.string() }),
  z.object({ clip: ClipDraftSchema, kind: z.literal("created"), state: AppStateSchema }),
])

export const ExportPackageSchema = z.object({
  exportedAt: z.string(),
  package: AppStateSchema,
  policy: z.string(),
})

export type ApiAppState = z.infer<typeof AppStateSchema>
export type ApiCandidate = z.infer<typeof CandidateSchema>
export type ApiChannel = z.infer<typeof ChannelSchema>
export type ApiClipDraft = z.infer<typeof ClipDraftSchema>
