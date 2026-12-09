import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { MediaIdSchema, type MediaSource } from "../domain/media"

export const ProcessingPermission = z.strictObject({
  sourceId: MediaIdSchema,
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  scope: z.literal("local_edit"),
  basis: z.enum(["owned", "creator_authorized"]),
  evidence: z.string().trim().min(1).max(500),
})

export const installProcessingPermission = (
  dir: string,
  source: MediaSource,
  manifest: unknown,
) => {
  const grant = ProcessingPermission.parse(manifest)
  if (
    source.origin !== "local_recording" ||
    grant.sourceId !== source.id ||
    grant.sha256 !== source.sha256
  ) {
    throw new Error("The permission must match the registered recording and SHA-256.")
  }
  const folder = join(dir, "permissions")
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  writeFileSync(join(folder, `${source.id}.json`), JSON.stringify(grant), {
    flag: "wx",
    mode: 0o600,
  })
}

export const processingAllowed = (dir: string | undefined, source: MediaSource) => {
  if (source.origin === "fixture") return source.permissionStatus === "fixture_only"
  if (!dir || !MediaIdSchema.safeParse(source.id).success) return false
  try {
    const manifest = readFileSync(join(dir, "permissions", `${source.id}.json`), "utf8")
    const grant = ProcessingPermission.parse(JSON.parse(manifest))
    return grant.sourceId === source.id && grant.sha256 === source.sha256
  } catch {
    return false
  }
}
