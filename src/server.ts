import { createApp } from "./server/app"
import { readEnv } from "./server/env"
import { openLocalMedia } from "./server/media-context"

import { runRenderLoop } from "./server/render-loop"

const port = Number(readEnv("PORT") ?? "3000")
const media = openLocalMedia()
const app = createApp(media)

const server = Bun.serve({
  fetch(request) {
    const url = new URL(request.url)
    if (!["127.0.0.1", "localhost"].includes(url.hostname)) {
      return new Response("Media Factory is available on localhost.", { status: 403 })
    }
    const origin = request.headers.get("Origin")
    if (
      request.headers.get("Sec-Fetch-Site") === "cross-site" ||
      (origin !== null && origin !== url.origin)
    ) {
      return new Response("Open Media Factory directly in your browser.", { status: 403 })
    }
    return app.fetch(request)
  },
  hostname: "127.0.0.1",
  port,
})

console.log(`Media Factory running at http://127.0.0.1:${port}`)

const controller = new AbortController()
const stop = () => {
  controller.abort()
  void server.stop()
}
process.once("SIGINT", stop)
process.once("SIGTERM", stop)

try {
  await runRenderLoop(media, controller.signal)
} finally {
  await server.stop(true)
  media.store.close()
}
