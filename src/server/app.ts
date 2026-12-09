import { swaggerUI } from "@hono/swagger-ui"
import { Scalar } from "@scalar/hono-api-reference"
import { Hono } from "hono"
import { serveStatic } from "hono/bun"
import { describeRoute, openAPIRouteHandler, resolver } from "hono-openapi"
import ky from "ky"
import { ZodError, z } from "zod"
import { MediaError } from "../domain/media"
import type { AppState } from "../domain/model"
import {
  AddChannelInputSchema,
  CandidateInputSchema,
  ChannelSlugSchema,
  ClipDraftInputSchema,
  PermissionInputSchema,
  StreamStatusInputSchema,
} from "../domain/model"
import {
  addCandidate,
  addChannel,
  createClipDraft,
  createSeedState,
  grantPermission,
  normalizeChannelInput,
  setStreamStatus,
} from "../domain/workflow"
import { readEnv } from "./env"
import { type MediaContext, mediaRoutes } from "./media-routes"

const HealthSchema = z.object({ status: z.literal("ok") })
const KickLookupInputSchema = z.object({ input: z.string().trim().min(1).max(120) })
const KickChannelResponseSchema = z.object({
  data: z.array(
    z.object({
      broadcaster_user_id: z.number().int(),
      slug: z.string(),
      stream_title: z.string().optional(),
      stream: z
        .object({
          is_live: z.boolean(),
          viewer_count: z.number().int().optional(),
        })
        .optional(),
    }),
  ),
})

type ServerState = {
  current: AppState
}

export const createApp = (media?: MediaContext): Hono => {
  const serverState: ServerState = { current: createSeedState() }
  const app = new Hono()

  app.onError((error, c) => {
    if (error instanceof MediaError) {
      return c.json({ error: error.message }, error.status)
    }
    if (error instanceof ZodError) {
      return c.json({ error: "Invalid request", issues: error.issues }, 400)
    }
    if (error instanceof RangeError) {
      return c.json({ error: error.message }, 400)
    }
    throw error
  })

  app.get(
    "/api/health",
    describeRoute({
      responses: {
        200: {
          content: { "application/json": { schema: resolver(HealthSchema) } },
          description: "Server is healthy",
        },
      },
      summary: "Health check",
      tags: ["System"],
    }),
    (c) => c.json({ status: "ok" }),
  )

  if (media) app.route("/api/media", mediaRoutes(media))

  app.get("/api/state", (c) => c.json({ ...serverState.current, mode: "demo" }))

  app.post("/api/channels", async (c) => {
    const input = AddChannelInputSchema.parse(await c.req.json())
    const result = addChannel(serverState.current, input)
    serverState.current = result.state
    return c.json(result)
  })

  app.post("/api/channels/permission", async (c) => {
    const input = PermissionInputSchema.parse(await c.req.json())
    serverState.current = grantPermission(serverState.current, input)
    return c.json(serverState.current)
  })

  app.post("/api/channels/live", async (c) => {
    const input = StreamStatusInputSchema.parse(await c.req.json())
    serverState.current = setStreamStatus(serverState.current, input)
    return c.json(serverState.current)
  })

  app.post("/api/candidates", async (c) => {
    const input = CandidateInputSchema.parse(await c.req.json())
    const result = addCandidate(serverState.current, input)
    serverState.current = result.state
    return c.json(result)
  })

  app.post("/api/sample-scan", (c) => {
    const channel = serverState.current.channels.find((item) => item.permissionStatus === "granted")
    if (channel === undefined) {
      return c.json({ error: "No permissioned channel is ready for a scan." }, 409)
    }
    const result = addCandidate(serverState.current, {
      channelId: channel.id,
      quote: "clip it, run that back",
      signal: "chat_spike",
      title: `${channel.displayName} catches the timing window`,
      windowEndSeconds: 924,
      windowStartSeconds: 886,
    })
    serverState.current = result.state
    return c.json(result)
  })

  app.post("/api/clips", async (c) => {
    const input = ClipDraftInputSchema.parse(await c.req.json())
    const result = createClipDraft(serverState.current, input)
    if (result.kind === "created") {
      serverState.current = result.state
    }
    return c.json(result, result.kind === "created" ? 200 : 409)
  })

  app.post("/api/kick/lookup", async (c) => {
    const input = KickLookupInputSchema.parse(await c.req.json())
    const token = readEnv("KICK_ACCESS_TOKEN")
    if (token === undefined || token.trim() === "") {
      return c.json({ error: "Set KICK_ACCESS_TOKEN to enable official Kick lookups." }, 503)
    }
    const slug = normalizeChannelInput(input.input)
    const response = await ky
      .get("https://api.kick.com/public/v1/channels", {
        headers: { Authorization: `Bearer ${token}` },
        searchParams: { slug: ChannelSlugSchema.parse(slug) },
        timeout: 10_000,
      })
      .json()
    return c.json(KickChannelResponseSchema.parse(response))
  })

  app.get("/api/export", (c) =>
    c.json({
      exportedAt: new Date().toISOString(),
      mode: "demo",
      package: serverState.current,
      policy: "Prototype data for demonstration. This export has no publishing authorization.",
    }),
  )

  app.get(
    "/openapi.json",
    openAPIRouteHandler(app, {
      documentation: {
        info: {
          description: "Local API for the SignalRoom Kick clipper MVP.",
          title: "SignalRoom API",
          version: "0.1.0",
        },
        servers: [{ description: "Local", url: "http://localhost:3000" }],
      },
    }),
  )
  app.get("/scalar", Scalar({ pageTitle: "SignalRoom API", theme: "saturn", url: "/openapi.json" }))
  app.get("/swagger", swaggerUI({ title: "SignalRoom API", url: "/openapi.json" }))

  app.use("/*", serveStatic({ root: "./dist/client" }))
  app.get("*", serveStatic({ path: "./dist/client/index.html" }))

  return app
}
