import type { MediaContext } from "./media-routes"
import { renderNext } from "./media-worker"

export async function runRenderLoop(media: MediaContext, signal: AbortSignal) {
  while (!signal.aborted) {
    if (!(await renderNext(media))) await Bun.sleep(1000)
  }
}
