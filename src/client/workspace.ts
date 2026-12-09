import type { MediaState, RenderJob } from "../domain/media"
import { escapeHtml } from "./format"

document.title = "Edited shorts · Media Factory"
const root = document.querySelector<HTMLElement>("#app")
if (!root) throw new Error("Missing workspace root")
root.className = "shorts-app"
root.innerHTML = `
<header class="shorts-header"><a href="/workspace" class="factory-name">Media Factory</a>
<nav aria-label="Workspace"><a href="/workspace" aria-current="page">Shorts workspace</a><a href="/">Channel desk</a></nav></header>
<main class="shorts-main"><div class="shorts-heading"><h1>Edited shorts</h1><span data-queue-count></span></div>
<p data-sync-error role="status"></p>
<div class="shorts-columns"><aside class="shorts-library" aria-label="Edit queue"><h2>Edit queue</h2><div data-short-list></div></aside>
<section class="shorts-detail" data-short-detail aria-label="Selected short">Loading edited shorts…</section></div></main>`

function element<T extends HTMLElement>(selector: string, parent: ParentNode = document): T {
  const node = parent.querySelector<T>(selector)
  if (!node) throw new Error(`Missing workspace element ${selector}`)
  return node
}

const detail = element("[data-short-detail]")
const list = element("[data-short-list]")
const syncError = element("[data-sync-error]")
let media: MediaState | undefined
let selected: string | undefined
let artifactSha = ""
let versionRequest = 0
let refreshSequence = 0
let listMarkup = ""
const decisionLabels = {
  approved: "Approved",
  rejected: "Rejected",
  changes_requested: "Changes requested",
}
const statusLabels = {
  succeeded: "Ready",
  queued: "Queued",
  running: "Rendering",
  failed: "Failed",
}

function showList() {
  if (!media) return
  const state = media
  const count = state.jobs.filter((job) => job.status === "succeeded").length
  element("[data-queue-count]").textContent = `${count} ready for playback`
  const markup =
    state.jobs
      .map((job) => {
        const review = state.reviews.find((r) => r.jobId === job.id)
        const src = state.sources.find((s) => s.id === job.sourceId)
        return `<button type="button" class="short-row" data-short-id="${escapeHtml(job.id)}" aria-pressed="${selected === job.id}">
      <strong>${escapeHtml(job.hook)}</strong><small>${escapeHtml(src?.fileName ?? "Recording")}</small>
      <span>${review ? decisionLabels[review.decision] : statusLabels[job.status]} · ${Math.round(job.endSeconds - job.startSeconds)} s</span></button>`
      })
      .join("") || '<p class="queue-empty">No edits yet.</p>'
  if (markup !== listMarkup) {
    listMarkup = markup
    list.innerHTML = markup
  }
}

function showHistory() {
  if (!media || !artifactSha || !selected) return
  const feedback = media.feedback.filter(
    (f) => f.jobId === selected && f.artifactSha256 === artifactSha,
  )
  const review = media.reviews.find((r) => r.jobId === selected && r.artifactSha256 === artifactSha)
  const history = element("[data-feedback-history]", detail)
  const markup =
    feedback
      .map(
        (f) =>
          `<li><time>${escapeHtml(new Date(f.createdAt).toLocaleString())}</time><p>${escapeHtml(f.note)}</p></li>`,
      )
      .join("") || "<li>No feedback on this version yet.</li>"
  if (history.innerHTML !== markup) history.innerHTML = markup
  element("[data-review-status]", detail).textContent = review
    ? decisionLabels[review.decision]
    : "Awaiting review"
  element<HTMLAnchorElement>("[data-download]", detail).hidden = review?.decision !== "approved"
}

function display(job?: RenderJob) {
  const request = ++versionRequest
  selected = job?.id
  artifactSha = ""
  detail.setAttribute("data-job-status", job?.status ?? "")
  showList()
  if (job?.status !== "succeeded") {
    const title = job ? statusLabels[job.status] : "Your shorts will appear here"
    const message =
      job?.error ||
      (job
        ? "This workspace updates as the edit queue changes."
        : "Start a capture in the desktop app. When an event finishes rendering, select its short here to play it and leave feedback.")
    detail.innerHTML = `<div class="shorts-empty"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(message)}</p></div>`
    return
  }

  const path = `/api/media/jobs/${encodeURIComponent(job.id)}`
  const review = media?.reviews.find((r) => r.jobId === job.id)
  detail.innerHTML = `<header class="short-title"><h2>${escapeHtml(job.hook)}</h2><span data-review-status>Loading version…</span></header>
    <div class="short-inspect"><div class="screen"><video data-short-player controls playsinline preload="metadata" src="${path}/video" aria-label="Edited short"></video></div>
    <div class="short-notes"><form data-form="short-feedback"><h3>Feedback</h3>
      <label for="short-note">Note for this edit</label><textarea id="short-note" name="note" maxlength="2000" required placeholder="What should change in the next cut?"></textarea>
      <button type="submit" class="button primary" disabled>Save feedback</button></form>
      <p data-save-status role="status"></p>
      <h3>Feedback history</h3><ul data-feedback-history></ul></div></div>
    <details class="short-review"><summary>Review and export</summary>
      <form data-form="short-review"><label>Hook<input name="hook" required maxlength="80" value="${escapeHtml(review?.hook ?? job.hook)}"></label>
      <label>Caption<input name="caption" maxlength="90" value="${escapeHtml(review?.caption ?? job.caption)}"></label>
      <fieldset><legend>Destinations</legend>
      ${[
        ["youtube_shorts", "YouTube Shorts"],
        ["tiktok", "TikTok"],
      ]
        .map(
          ([id, label]) =>
            `<label><input type="checkbox" name="destination" value="${id}" ${!review || review.destinations.includes(id ?? "") ? "checked" : ""}>${label}</label>`,
        )
        .join("")}</fieldset>
      <label>Review note<textarea name="note" maxlength="2000">${escapeHtml(review?.note ?? "")}</textarea></label>
      <div class="review-buttons"><button class="button primary" disabled value="approved">Approve version</button>
      <button class="button secondary" disabled value="changes_requested">Request changes</button><button class="button secondary" disabled value="rejected">Reject</button></div>
      <p data-decision-status role="status"></p></form>
      <a data-download hidden href="${path}/package">Download approved package</a></details>`
  const player = element<HTMLVideoElement>("video", detail)
  player.addEventListener("error", () => {
    element("[data-save-status]", detail).textContent = "The player could not load this video."
  })
  void (async () => {
    try {
      const response = await fetch(`${path}/video`, { method: "HEAD" })
      const sha = response.headers.get("X-Artifact-SHA256")
      if (!response.ok || !sha)
        throw new Error("Could not verify the rendered video. Reopen this short to retry.")
      if (request !== versionRequest) return
      artifactSha = sha
      for (const button of detail.querySelectorAll<HTMLButtonElement>("form button"))
        button.disabled = false
      showHistory()
    } catch (error) {
      if (request === versionRequest)
        element("[data-save-status]", detail).textContent = String(error)
    }
  })()
}

async function refresh() {
  const sequence = ++refreshSequence
  try {
    const response = await fetch("/api/media", { cache: "no-store" })
    if (!response.ok) throw new Error("Could not load the edit queue.")
    const state: MediaState = await response.json()
    if (sequence !== refreshSequence) return
    media = state
    syncError.textContent = ""
    const job =
      state.jobs.find((j) => j.id === selected) ??
      state.jobs.find((j) => j.status === "succeeded") ??
      state.jobs[0]
    if (job?.id !== selected || detail.getAttribute("data-job-status") !== (job?.status ?? ""))
      display(job)
    else {
      showList()
      showHistory()
    }
  } catch {
    if (sequence === refreshSequence)
      syncError.textContent = "The workspace could not reach the local editor. Retrying…"
  }
}

list.addEventListener("click", (e) => {
  const button =
    e.target instanceof Element && e.target.closest<HTMLButtonElement>("[data-short-id]")
  if (button) display(media?.jobs.find((job) => job.id === button.getAttribute("data-short-id")))
})

detail.addEventListener("submit", async (e) => {
  e.preventDefault()
  const form = e.target
  if (
    !(form instanceof HTMLFormElement) ||
    !selected ||
    !artifactSha ||
    form.getAttribute("data-saving")
  )
    return
  const data = new FormData(form)
  const feedback = form.getAttribute("data-form") === "short-feedback"
  const submit =
    e instanceof SubmitEvent && e.submitter instanceof HTMLButtonElement ? e.submitter : null
  const payload = feedback
    ? { note: data.get("note") }
    : {
        hook: data.get("hook"),
        caption: data.get("caption"),
        destinations: data.getAll("destination"),
        decision: submit?.value,
        note: data.get("note"),
        reviewer: "Earl Perry",
      }
  const status = element(feedback ? "[data-save-status]" : "[data-decision-status]", detail)
  const request = versionRequest
  form.setAttribute("data-saving", "true")
  status.textContent = "Saving…"
  try {
    const response = await fetch(
      `/api/media/jobs/${encodeURIComponent(selected)}/${feedback ? "feedback" : "review"}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, artifactSha256: artifactSha }),
      },
    )
    if (!response.ok) throw new Error((await response.json()).error || "Could not save the review.")
    if (request === versionRequest) {
      status.textContent = feedback ? "Feedback saved." : "Review saved."
      if (feedback && new FormData(form).get("note") === data.get("note")) form.reset()
    }
    await refresh()
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "Could not save. Try again."
  } finally {
    form.removeAttribute("data-saving")
  }
})

void refresh()
window.setInterval(() => {
  if (!document.hidden) void refresh()
}, 5000)
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refresh()
})
