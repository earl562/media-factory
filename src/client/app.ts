import type { ApiAppState } from "../domain/api-schema"
import type { MediaState } from "../domain/media"
import {
  ApiRequestError,
  addChannelRequest,
  draftClipRequest,
  exportPackageRequest,
  getState,
  runSampleScanRequest,
} from "./api"
import { escapeHtml } from "./format"
import { renderApp } from "./render"

type ClientState = {
  readonly busy: boolean
  readonly error: string | undefined
  readonly selectedCandidateId: string | undefined
  readonly state: ApiAppState | undefined
}

let clientState: ClientState = {
  busy: true,
  error: undefined,
  selectedCandidateId: undefined,
  state: undefined,
}

const root = document.querySelector<HTMLDivElement>("#app")
if (root === null) {
  throw new Error("Missing app root")
}

const setState = (next: ClientState): void => {
  clientState = next
  render()
}

const render = (): void => {
  if (clientState.state === undefined) {
    root.innerHTML = '<main class="boot">Loading SignalRoom</main>'
    return
  }
  root.innerHTML = renderApp({
    busy: clientState.busy,
    error: clientState.error,
    selectedCandidateId: clientState.selectedCandidateId,
    state: clientState.state,
  })
  bindUi(root)
  void loadMediaQueue().catch(() => undefined)
}

const load = async (): Promise<void> => {
  try {
    const state = await getState()
    setState({
      busy: false,
      error: undefined,
      selectedCandidateId: state.candidates[0]?.id,
      state,
    })
  } catch (error) {
    setState({
      busy: false,
      error: messageFromError(error),
      selectedCandidateId: undefined,
      state: emptyState,
    })
  }
}

const bindUi = (container: HTMLElement): void => {
  container.querySelector('[data-action="sample-scan"]')?.addEventListener("click", runSampleScan)
  container.querySelector('[data-action="export"]')?.addEventListener("click", exportPackage)
  container.querySelector('[data-form="channel"]')?.addEventListener("submit", submitChannel)
  container.querySelector('[data-form="draft"]')?.addEventListener("submit", submitDraft)
  for (const button of container.querySelectorAll('[data-action="select-candidate"]')) {
    button.addEventListener("click", () => {
      const candidateId = button.getAttribute("data-candidate-id") ?? undefined
      setState({ ...clientState, selectedCandidateId: candidateId })
    })
  }
  for (const form of container.querySelectorAll<HTMLFormElement>('[data-form="media-review"]')) {
    form.addEventListener("submit", submitMediaReview)
  }
}

const runSampleScan = async (): Promise<void> => {
  await withBusy(async () => {
    const state = await runSampleScanRequest()
    setState({
      busy: false,
      error: undefined,
      selectedCandidateId: state.candidates[0]?.id,
      state,
    })
  })
}

const submitChannel = async (event: Event): Promise<void> => {
  event.preventDefault()
  const form = event.currentTarget
  if (!(form instanceof HTMLFormElement)) {
    return
  }
  const data = new FormData(form)
  await withBusy(async () => {
    const state = await addChannelRequest({
      displayName: String(data.get("displayName") ?? ""),
      input: String(data.get("input") ?? ""),
    })
    setState({ ...clientState, busy: false, error: undefined, state })
  })
}

const submitDraft = async (event: Event): Promise<void> => {
  event.preventDefault()
  const selectedCandidateId = clientState.selectedCandidateId
  if (selectedCandidateId === undefined) {
    setState({ ...clientState, error: "Select a moment before drafting." })
    return
  }
  const form = event.currentTarget
  if (!(form instanceof HTMLFormElement)) {
    return
  }
  const data = new FormData(form)
  await withBusy(async () => {
    const state = await draftClipRequest({
      candidateId: selectedCandidateId,
      caption: String(data.get("caption") ?? ""),
      hashtags: String(data.get("hashtags") ?? "")
        .split(/\s+/u)
        .filter((tag) => tag.length > 0),
      hook: String(data.get("hook") ?? ""),
    })
    setState({ ...clientState, busy: false, error: undefined, selectedCandidateId, state })
  })
}

const exportPackage = async (): Promise<void> => {
  await withBusy(async () => {
    const payload = await exportPackageRequest()
    const blob = new Blob([payload], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = "signalroom-export.json"
    link.click()
    URL.revokeObjectURL(url)
    setState({ ...clientState, busy: false, error: undefined })
  })
}

const withBusy = async (work: () => Promise<void>): Promise<void> => {
  if (clientState.state === undefined) {
    return
  }
  setState({ ...clientState, busy: true, error: undefined })
  try {
    await work()
  } catch (error) {
    setState({ ...clientState, busy: false, error: messageFromError(error) })
  }
}

const messageFromError = (error: unknown): string => {
  if (error instanceof ApiRequestError) {
    return `${error.status}: ${error.message}`
  }
  if (error instanceof Error) {
    return error.message
  }
  return "Unknown client failure"
}

const emptyState: ApiAppState = {
  candidates: [],
  channels: [],
  clips: [],
}

void load()

const loadMediaQueue = async (): Promise<void> => {
  const response = await fetch("/api/media")
  if (!response.ok || !response.headers.get("Content-Type")?.includes("application/json")) return
  const media = (await response.json()) as MediaState
  const panel = document.createElement("section")
  panel.className = "panel"
  panel.id = "media-review-queue"
  panel.innerHTML = `<div class="panel-head"><h2>Rendered videos</h2><span class="pill info">Review exact versions</span></div>
    <div class="rows">${
      media.jobs
        .map((job) => {
          const review = media.reviews.find((item) => item.jobId === job.id)
          const feedback = media.feedback.filter((item) => item.jobId === job.id)
          return `<article class="draft-row">
      <div><strong>${escapeHtml(job.hook)}</strong><span>${escapeHtml(job.status)} · fixture / local workflow</span></div>
      ${job.status === "succeeded" ? `<video controls preload="metadata" style="width:100%;max-height:520px" src="/api/media/jobs/${encodeURIComponent(job.id)}/video"></video>` : ""}
      ${job.error ? `<p>${escapeHtml(job.error)}</p>` : ""}
      ${
        job.status === "succeeded"
          ? `<form class="review-form" data-form="media-review" data-job-id="${escapeHtml(job.id)}">
        <label><span class="field-label">Hook</span><input name="hook" maxlength="80" required value="${escapeHtml(review?.hook ?? job.hook)}" /></label>
        <label><span class="field-label">Caption</span><input name="caption" maxlength="90" value="${escapeHtml(review?.caption ?? job.caption)}" /></label>
        <fieldset><legend>Intended destinations</legend>
          <label><input type="checkbox" name="destination" value="youtube_shorts" ${!review || review.destinations.includes("youtube_shorts") ? "checked" : ""}/> YouTube Shorts</label>
          <label><input type="checkbox" name="destination" value="tiktok" ${!review || review.destinations.includes("tiktok") ? "checked" : ""}/> TikTok</label>
        </fieldset>
        <label><span class="field-label">Feedback / review note</span><textarea name="note" maxlength="2000" placeholder="What should change?">${escapeHtml(review?.note ?? "")}</textarea></label>
        <div class="review-actions">
          <button class="button primary" type="submit" data-decision="approved">Approve this version</button>
          <button class="button secondary" type="submit" data-decision="changes_requested">Request changes</button>
          <button class="button secondary" type="submit" data-decision="rejected">Reject</button>
          ${review?.decision === "approved" ? `<a class="button secondary" href="/api/media/jobs/${encodeURIComponent(job.id)}/package">Download approved package</a>` : ""}
        </div>
        <p class="review-status">${review ? `Latest decision: ${escapeHtml(review.decision)} · revision ${escapeHtml(review.revisionSha256.slice(0, 12))}` : "Not reviewed"}</p>
        ${feedback.map((item) => `<p class="feedback-note"><strong>${escapeHtml(item.createdAt)}</strong> ${escapeHtml(item.note)}</p>`).join("")}
      </form>`
          : ""
      }
    </article>`
        })
        .join("") || '<div class="empty">No render jobs yet.</div>'
    }</div>`
  root.querySelector("#media-review-queue")?.replaceWith(panel)
  if (!root.querySelector("#media-review-queue"))
    root.querySelector(".queue-column")?.prepend(panel)
  for (const form of panel.querySelectorAll<HTMLFormElement>('[data-form="media-review"]')) {
    form.addEventListener("submit", submitMediaReview)
  }
}

const submitMediaReview = async (event: SubmitEvent): Promise<void> => {
  event.preventDefault()
  const form = event.currentTarget
  if (!(form instanceof HTMLFormElement)) return
  const jobId = form.getAttribute("data-job-id")
  const submitter = event.submitter
  const decision =
    submitter instanceof HTMLButtonElement ? submitter.getAttribute("data-decision") : undefined
  const video = form.closest("article")?.querySelector("video")
  const videoPath = video instanceof HTMLVideoElement ? new URL(video.src).pathname : ""
  const sha = await fetch(videoPath, { method: "HEAD" }).then((r) =>
    r.headers.get("X-Artifact-SHA256"),
  )
  if (!jobId || !decision || !sha) return
  const data = new FormData(form)
  const response = await fetch(`/api/media/jobs/${encodeURIComponent(jobId)}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      artifactSha256: sha,
      decision,
      hook: String(data.get("hook") ?? ""),
      caption: String(data.get("caption") ?? ""),
      destinations: data.getAll("destination"),
      note: String(data.get("note") ?? ""),
      reviewer: "Earl Perry",
    }),
  })
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string }
    window.alert(body.error ?? "Review could not be saved.")
    return
  }
  await loadMediaQueue()
}
