import { openLocalMedia } from "./server/media-context"
import { renderNext } from "./server/media-worker"

import { runRenderLoop } from "./server/render-loop"

const media = openLocalMedia()
const controller = new AbortController()
const stop = () => controller.abort()
process.on("SIGINT", stop)
process.on("SIGTERM", stop)

try {
  if (Bun.argv.includes("--once")) {
    await renderNext(media)
  } else {
    console.log("Media Factory render worker is ready.")
    await runRenderLoop(media, controller.signal)
  }
} finally {
  media.store.close()
}
