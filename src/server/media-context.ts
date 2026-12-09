import { mkdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { mediaProjectRoot } from "./media-files"
import type { MediaContext } from "./media-routes"
import { openMediaStore } from "./media-store"

export const openLocalMedia = (): MediaContext => {
  const configuredDir = Bun.env["MEDIA_FACTORY_DATA_DIR"]
  const dataDir = configuredDir
    ? resolve(configuredDir)
    : join(mediaProjectRoot, "data", "media-factory")
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  return {
    projectRoot: mediaProjectRoot,
    dataDir,
    store: openMediaStore(join(dataDir, "media.sqlite"), dataDir),
  }
}
