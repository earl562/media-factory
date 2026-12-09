import { openLocalMedia } from "./server/media-context"
import { renderNext } from "./server/media-worker"

const media = openLocalMedia()
let stopping = false
const stop = () => {
  stopping = true
}
process.on("SIGINT", stop)
process.on("SIGTERM", stop)

try {
  if (Bun.argv.includes("--once")) {
    await renderNext(media)
  } else {
    console.log("Media Factory render worker is ready.")
    while (!stopping) {
      if (!(await renderNext(media))) await Bun.sleep(1000)
    }
  }
} finally {
  media.store.close()
}
