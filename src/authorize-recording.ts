import { openLocalMedia } from "./server/media-context"
import { hashFile, resolveSourcePath } from "./server/media-files"
import { installProcessingPermission, ProcessingPermission } from "./server/processing-permission"

const path = Bun.argv[2]
if (!path) throw new Error("Usage: bun src/authorize-recording.ts permission.json")
const grant = ProcessingPermission.parse(await Bun.file(path).json())
const media = openLocalMedia()
try {
  const source = media.store.findSource(grant.sourceId)
  if (source?.origin !== "local_recording") throw new Error("Register the local recording first.")
  const recording = await resolveSourcePath(media.projectRoot, source.fileName, source.origin)
  if ((await hashFile(recording)) !== grant.sha256) throw new Error("Recording SHA-256 mismatch.")
  installProcessingPermission(media.dataDir, source, grant)
  console.log("Local editing permission recorded for", source.id)
} finally {
  media.store.close()
}
