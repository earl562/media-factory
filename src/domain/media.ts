import { z } from "zod"

export const MediaIdSchema = z.uuid()
export const SourceInputSchema = z.strictObject({
  fileName: z.string().trim().min(1).max(255),
})
export const RenderInputSchema = z.strictObject({
  sourceId: MediaIdSchema,
  startSeconds: z.number().nonnegative().max(1_000_000),
  endSeconds: z.number().positive().max(1_000_000),
  hook: z.string().trim().min(1).max(80),
  caption: z.string().trim().max(90),
})
export type RenderInput = z.infer<typeof RenderInputSchema>

export type MediaSource = {
  id: string
  fileName: string
  origin: "fixture" | "local_recording"
  permissionStatus: "fixture_only" | "pending"
  sha256: string
  durationSeconds: number
  createdAt: string
}

export type RenderJob = RenderInput & {
  id: string
  status: "queued" | "running" | "succeeded" | "failed"
  attempts: number
  error: string | null
  createdAt: string
}

export type ReviewDecision = "changes_requested" | "rejected" | "approved"
export type ReviewRecord = {
  id: string
  jobId: string
  artifactSha256: string
  decision: ReviewDecision
  hook: string
  caption: string
  destinations: string[]
  revisionSha256: string
  note: string | null
  reviewer: string
  createdAt: string
}

export type FeedbackRecord = {
  id: string
  jobId: string
  artifactSha256: string
  note: string
  createdAt: string
}

export type MediaState = {
  sources: MediaSource[]
  jobs: RenderJob[]
  reviews: ReviewRecord[]
  feedback: FeedbackRecord[]
}

export const ReviewInputSchema = z.strictObject({
  artifactSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  decision: z.enum(["changes_requested", "rejected", "approved"]),
  hook: z.string().trim().min(1).max(80),
  caption: z.string().trim().max(90),
  destinations: z
    .array(z.enum(["youtube_shorts", "tiktok"]))
    .min(1)
    .max(2),
  note: z.string().trim().max(2000).optional(),
  reviewer: z.literal("Earl Perry"),
})

export class MediaError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 503,
    message: string,
  ) {
    super(message)
  }
}
