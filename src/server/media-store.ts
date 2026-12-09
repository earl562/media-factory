import { Database } from "bun:sqlite"
import { createHash } from "node:crypto"
import {
  MediaError,
  type MediaSource,
  type RenderInput,
  type RenderJob,
  type ReviewRecord,
} from "../domain/media"
import { processingAllowed } from "./processing-permission"

export type ClaimedJob = RenderJob & { leaseId: string; rendererRevision: string }
export type RenderArtifact = {
  jobId: string
  attemptId: string
  sha256: string
  durationSeconds: number
}
type ReviewRow = Omit<ReviewRecord, "destinations"> & { destinations: string }
const jobFields =
  "id, sourceId, startSeconds, endSeconds, hook, caption, status, attempts, error, createdAt"
const leaseMs = 5 * 60_000
const maxAttempts = 3

export const openMediaStore = (file: string, permissionDir?: string) => {
  const db = new Database(file, { strict: true })
  try {
    db.run("PRAGMA busy_timeout = 5000")
    db.run("PRAGMA journal_mode = WAL")
    db.run("PRAGMA foreign_keys = ON")
    db.transaction(() => {
      const version = db
        .query<{ user_version: number }, []>("PRAGMA user_version")
        .get()?.user_version
      if (version === 1) return
      if (version !== 0) throw new Error("Unsupported Media Factory schema version.")
      db.exec(`
        CREATE TABLE sources (
          id TEXT PRIMARY KEY NOT NULL,
          fileName TEXT NOT NULL,
          origin TEXT NOT NULL CHECK (origin IN ('fixture', 'local_recording')),
          permissionStatus TEXT NOT NULL CHECK (
            (origin = 'fixture' AND permissionStatus = 'fixture_only') OR
            (origin = 'local_recording' AND permissionStatus = 'pending')
          ),
          sha256 TEXT NOT NULL,
          durationSeconds REAL NOT NULL CHECK (durationSeconds > 0),
          createdAt TEXT NOT NULL,
          UNIQUE (origin, fileName, sha256)
        );
        CREATE TABLE jobs (
          id TEXT PRIMARY KEY NOT NULL,
          sourceId TEXT NOT NULL REFERENCES sources(id),
          startSeconds REAL NOT NULL CHECK (startSeconds >= 0),
          endSeconds REAL NOT NULL CHECK (endSeconds > startSeconds AND endSeconds - startSeconds <= 60),
          hook TEXT NOT NULL,
          caption TEXT NOT NULL,
          inputKey TEXT NOT NULL UNIQUE,
          rendererRevision TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
          attempts INTEGER NOT NULL DEFAULT 0,
          leaseId TEXT,
          leaseUntil INTEGER,
          error TEXT,
          createdAt TEXT NOT NULL
        );
        CREATE INDEX jobs_queue ON jobs(status, createdAt);
        CREATE TABLE artifacts (
          jobId TEXT PRIMARY KEY NOT NULL REFERENCES jobs(id),
          attemptId TEXT NOT NULL UNIQUE,
          sha256 TEXT NOT NULL,
          durationSeconds REAL NOT NULL CHECK (durationSeconds > 0)
        );
        PRAGMA user_version = 1;
      `)
    }).immediate()
  } catch (error) {
    db.close()
    throw error
  }

  db.run(`CREATE TABLE IF NOT EXISTS feedback (
    id TEXT PRIMARY KEY NOT NULL,
    jobId TEXT NOT NULL REFERENCES jobs(id),
    artifactSha256 TEXT NOT NULL,
    note TEXT NOT NULL,
    createdAt TEXT NOT NULL
  )`)
  db.run(`CREATE TABLE IF NOT EXISTS reviews (
    id TEXT PRIMARY KEY NOT NULL,
    jobId TEXT NOT NULL REFERENCES jobs(id),
    artifactSha256 TEXT NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('changes_requested', 'rejected', 'approved')),
    hook TEXT NOT NULL,
    caption TEXT NOT NULL,
    destinations TEXT NOT NULL,
    revisionSha256 TEXT NOT NULL,
    note TEXT,
    reviewer TEXT NOT NULL,
    createdAt TEXT NOT NULL
  )`)

  const findSource = (id: string) =>
    db.query<MediaSource, [string]>("SELECT * FROM sources WHERE id = ?").get(id)
  const findJob = (id: string) =>
    db.query<RenderJob, [string]>(`SELECT ${jobFields} FROM jobs WHERE id = ?`).get(id)

  const saveSource = db.transaction((source: MediaSource) => {
    db.query(`
        INSERT INTO sources (id, fileName, origin, permissionStatus, sha256, durationSeconds, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (origin, fileName, sha256) DO NOTHING
      `).run(
      source.id,
      source.fileName,
      source.origin,
      source.permissionStatus,
      source.sha256,
      source.durationSeconds,
      source.createdAt,
    )
    return db
      .query<MediaSource, [string, string, string]>(
        "SELECT * FROM sources WHERE origin = ? AND fileName = ? AND sha256 = ?",
      )
      .get(source.origin, source.fileName, source.sha256)
  }).immediate

  return {
    close: () => db.close(),
    findSource,
    addFeedback: (jobId: string, artifactSha256: string, note: string) => {
      const record = {
        id: crypto.randomUUID(),
        jobId,
        artifactSha256,
        note,
        createdAt: new Date().toISOString(),
      }
      db.query("INSERT INTO feedback VALUES (?, ?, ?, ?, ?)").run(
        record.id,
        jobId,
        artifactSha256,
        note,
        record.createdAt,
      )
      return record
    },
    listFeedback: (jobId: string) =>
      db
        .query<
          {
            id: string
            jobId: string
            artifactSha256: string
            note: string
            createdAt: string
          },
          [string]
        >("SELECT * FROM feedback WHERE jobId = ? ORDER BY createdAt, id")
        .all(jobId),
    list: db.transaction(() => ({
      sources: db.query<MediaSource, []>("SELECT * FROM sources ORDER BY createdAt DESC, id").all(),
      jobs: db
        .query<RenderJob, []>(`SELECT ${jobFields} FROM jobs ORDER BY createdAt DESC, id`)
        .all(),
      reviews: db
        .query<ReviewRow, []>("SELECT * FROM reviews ORDER BY rowid DESC")
        .all()
        .map((review) => ({
          ...review,
          destinations: JSON.parse(review.destinations) as string[],
        })),
      feedback: db
        .query<
          { id: string; jobId: string; artifactSha256: string; note: string; createdAt: string },
          []
        >("SELECT * FROM feedback ORDER BY createdAt DESC, id")
        .all(),
    })),
    saveSource,
    importFinishedEdit: db.transaction((source: MediaSource, title: string, attemptId: string) => {
      const inputKey = `finished-edit:${source.sha256}`
      const prior = db
        .query<{ id: string }, [string]>("SELECT id FROM jobs WHERE inputKey = ?")
        .get(inputKey)
      if (prior) return { id: prior.id, inserted: false }
      const saved = saveSource(source)
      if (!saved) throw new Error("Could not register the existing edit")
      const id = crypto.randomUUID()
      db.query(`
        INSERT INTO jobs (id, sourceId, startSeconds, endSeconds, hook, caption, inputKey,
          rendererRevision, status, attempts, createdAt)
        VALUES (?, ?, 0, ?, ?, '', ?, 'imported-finished-edit', 'succeeded', 0, ?)
      `).run(id, saved.id, source.durationSeconds, title, inputKey, source.createdAt)
      db.query("INSERT INTO artifacts VALUES (?, ?, ?, ?)").run(
        id,
        attemptId,
        source.sha256,
        source.durationSeconds,
      )
      return { id, inserted: true }
    }).immediate,
    queue: db.transaction((input: RenderInput, rendererRevision: string) => {
      const source = findSource(input.sourceId)
      if (!source) throw new MediaError(404, "Video source does not exist.")
      if (!processingAllowed(permissionDir, source)) {
        throw new MediaError(409, "This recording needs verified permission before processing.")
      }
      const duration = input.endSeconds - input.startSeconds
      if (duration < 1 || duration > 60 || input.endSeconds > source.durationSeconds) {
        throw new MediaError(400, "Choose a window of 1 to 60 seconds within the source video.")
      }
      const inputKey = createHash("sha256")
        .update(
          JSON.stringify([
            source.id,
            source.sha256,
            input.startSeconds,
            input.endSeconds,
            input.hook,
            input.caption,
            rendererRevision,
          ]),
        )
        .digest("hex")
      db.query(`
        INSERT INTO jobs (id, sourceId, startSeconds, endSeconds, hook, caption, inputKey,
          rendererRevision, status, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?) ON CONFLICT (inputKey) DO NOTHING
      `).run(
        crypto.randomUUID(),
        source.id,
        input.startSeconds,
        input.endSeconds,
        input.hook,
        input.caption,
        inputKey,
        rendererRevision,
        new Date().toISOString(),
      )
      return db
        .query<RenderJob, [string]>(`SELECT ${jobFields} FROM jobs WHERE inputKey = ?`)
        .get(inputKey)
    }).immediate,
    claim: db.transaction((now = Date.now()) => {
      db.query(`
        UPDATE jobs SET status = CASE WHEN attempts >= ? THEN 'failed' ELSE 'queued' END,
          leaseId = NULL, leaseUntil = NULL, error = 'Worker stopped before completing the render.'
        WHERE status = 'running' AND leaseUntil <= ?
      `).run(maxAttempts, now)
      return db
        .query<ClaimedJob, [string, number]>(`
        UPDATE jobs SET status = 'running', leaseId = ?, leaseUntil = ?, attempts = attempts + 1,
          error = NULL
        WHERE id = (
          SELECT id FROM jobs WHERE status = 'queued'
            AND NOT EXISTS (SELECT 1 FROM jobs WHERE status = 'running')
          ORDER BY createdAt, id LIMIT 1
        )
        RETURNING ${jobFields}, leaseId, rendererRevision
      `)
        .get(crypto.randomUUID(), now + leaseMs)
    }).immediate,
    complete: db.transaction((job: ClaimedJob, sha256: string, durationSeconds: number) => {
      const result = db
        .query(`
        UPDATE jobs SET status = 'succeeded', leaseId = NULL, leaseUntil = NULL
        WHERE id = ? AND leaseId = ? AND status = 'running' AND leaseUntil > ?
      `)
        .run(job.id, job.leaseId, Date.now())
      if (result.changes === 0) return false
      db.query("INSERT INTO artifacts VALUES (?, ?, ?, ?)").run(
        job.id,
        job.leaseId,
        sha256,
        durationSeconds,
      )
      return true
    }).immediate,
    fail: (job: ClaimedJob, error: string) => {
      db.query(`
        UPDATE jobs SET status = 'failed', error = ?, leaseId = NULL, leaseUntil = NULL
        WHERE id = ? AND leaseId = ? AND status = 'running'
      `).run(error, job.id, job.leaseId)
    },
    retry: db.transaction((id: string) => {
      db.query(`
        UPDATE jobs SET status = 'queued', error = NULL WHERE id = ? AND status = 'failed'
          AND attempts < ?
      `).run(id, maxAttempts)
      return findJob(id)
    }).immediate,
    findArtifact: (id: string) =>
      db.query<RenderArtifact, [string]>("SELECT * FROM artifacts WHERE jobId = ?").get(id),
    latestReview: (id: string) => {
      const review = db
        .query<ReviewRow, [string]>(
          "SELECT * FROM reviews WHERE jobId = ? ORDER BY rowid DESC LIMIT 1",
        )
        .get(id)
      return review
        ? { ...review, destinations: JSON.parse(review.destinations) as string[] }
        : null
    },
    addReview: (
      jobId: string,
      input: Omit<ReviewRecord, "id" | "jobId" | "revisionSha256" | "createdAt">,
    ) => {
      const artifact = db
        .query<RenderArtifact, [string]>("SELECT * FROM artifacts WHERE jobId = ?")
        .get(jobId)
      if (!artifact) throw new MediaError(404, "This job has no completed video.")
      if (artifact.sha256 !== input.artifactSha256) {
        throw new MediaError(409, "Reload the current video before reviewing it.")
      }
      const revisionSha256 = createHash("sha256")
        .update(JSON.stringify([artifact.sha256, input.hook, input.caption, input.destinations]))
        .digest("hex")
      const record: ReviewRecord = {
        ...input,
        id: crypto.randomUUID(),
        jobId,
        revisionSha256,
        createdAt: new Date().toISOString(),
      }
      db.query("INSERT INTO reviews VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
        record.id,
        record.jobId,
        record.artifactSha256,
        record.decision,
        record.hook,
        record.caption,
        JSON.stringify(record.destinations),
        record.revisionSha256,
        record.note,
        record.reviewer,
        record.createdAt,
      )
      return record
    },
  }
}

export type MediaStore = ReturnType<typeof openMediaStore>
