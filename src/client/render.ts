import type { ApiAppState, ApiCandidate, ApiChannel, ApiClipDraft } from "../domain/api-schema"
import { escapeHtml, formatChannelStatus, formatViewers, formatWindow } from "./format"

export type ViewModel = {
  readonly busy: boolean
  readonly error: string | undefined
  readonly selectedCandidateId: string | undefined
  readonly state: ApiAppState
}

export const renderApp = (model: ViewModel): string => {
  const selected = getSelectedCandidate(model.state, model.selectedCandidateId)
  const selectedChannel = selected
    ? model.state.channels.find((channel) => channel.id === selected.channelId)
    : undefined
  return `
    <aside class="sidebar">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true"></span>
        <div>
          <strong>SignalRoom</strong>
          <span>Kick clip desk</span>
        </div>
      </div>
      <nav class="nav" aria-label="Workflow">
        <a href="/workspace">Edited shorts</a>
        <a href="#channels">Channels</a>
        <a href="#moments">Moments</a>
        <a href="#drafts">Drafts</a>
      </nav>
      <a class="doc-link" href="/scalar" target="_blank" rel="noreferrer">API docs</a>
    </aside>
    <main class="workspace">
      <section class="topbar" aria-live="polite">
        <div>
          <p class="overline">Permission-first clipping</p>
          <h1>Clip queue for Deen and Kick streamers</h1>
        </div>
        <div class="toolbar">
          <a class="button secondary" href="/workspace">Open shorts workspace</a>
          <button class="button secondary" data-action="sample-scan" ${model.busy ? "disabled" : ""}>Run sample scan</button>
          <button class="button primary" data-action="export" ${model.busy ? "disabled" : ""}>Export package</button>
        </div>
      </section>
      ${model.error ? `<div class="alert" role="alert">${escapeHtml(model.error)}</div>` : ""}
      <section class="layout-grid">
        <div class="queue-column">
          ${renderStats(model.state)}
          ${renderChannels(model.state.channels)}
          ${renderCandidates(model.state.candidates, model.selectedCandidateId)}
          ${renderDrafts(model.state.clips)}
        </div>
        ${renderStage(selected, selectedChannel, model.state.clips)}
      </section>
    </main>
  `
}

const renderStats = (state: ApiAppState): string => {
  const ready = state.channels.filter((channel) => channel.permissionStatus === "granted").length
  const live = state.channels.filter((channel) => channel.isLive).length
  return `
    <section class="metric-strip" aria-label="Clipper status">
      ${renderMetric("Permissioned", String(ready))}
      ${renderMetric("Live", String(live))}
      ${renderMetric("Moments", String(state.candidates.length))}
      ${renderMetric("Drafts", String(state.clips.length))}
    </section>
  `
}

const renderMetric = (label: string, value: string): string => `
  <div class="metric">
    <span>${escapeHtml(label)}</span>
    <strong>${escapeHtml(value)}</strong>
  </div>
`

const renderChannels = (channels: readonly ApiChannel[]): string => `
  <section id="channels" class="panel">
    <div class="panel-head">
      <h2>Channels</h2>
      <span class="pill neutral">${channels.length} tracked</span>
    </div>
    <form class="inline-form" data-form="channel">
      <label>
        <span class="field-label">Display name</span>
        <input name="displayName" value="AB" autocomplete="off" required />
      </label>
      <label>
        <span class="field-label">Kick slug or URL</span>
        <input name="input" value="ab" autocomplete="off" required />
      </label>
      <button class="button secondary" type="submit">Add</button>
    </form>
    <div class="rows">
      ${channels.map(renderChannel).join("")}
    </div>
  </section>
`

const renderChannel = (channel: ApiChannel): string => `
  <article class="work-row">
    <div>
      <strong>${escapeHtml(channel.displayName)}</strong>
      <span>@${escapeHtml(channel.slug)} · ${formatViewers(channel.viewerCount)} viewers</span>
    </div>
    <span class="pill ${channel.permissionStatus === "granted" ? "success" : "warning"}">
      ${escapeHtml(formatChannelStatus(channel))}
    </span>
  </article>
`

const renderCandidates = (
  candidates: readonly ApiCandidate[],
  selectedCandidateId: string | undefined,
): string => `
  <section id="moments" class="panel">
    <div class="panel-head">
      <h2>Moments</h2>
      <span class="pill info">Signal queue</span>
    </div>
    <div class="rows">
      ${
        candidates.length === 0
          ? '<div class="empty">No moments yet.</div>'
          : candidates.map((candidate) => renderCandidate(candidate, selectedCandidateId)).join("")
      }
    </div>
  </section>
`

const renderCandidate = (
  candidate: ApiCandidate,
  selectedCandidateId: string | undefined,
): string => `
  <button class="work-row selectable ${candidate.id === selectedCandidateId ? "selected" : ""}"
    data-action="select-candidate"
    data-candidate-id="${escapeHtml(candidate.id)}"
    aria-pressed="${candidate.id === selectedCandidateId}">
    <div>
      <strong>${escapeHtml(candidate.title)}</strong>
      <span>${escapeHtml(formatWindow(candidate))} · ${escapeHtml(candidate.quote)}</span>
    </div>
    <span class="score">${candidate.score}</span>
  </button>
`

const renderDrafts = (clips: readonly ApiClipDraft[]): string => `
  <section id="drafts" class="panel">
    <div class="panel-head">
      <h2>Drafts</h2>
      <span class="pill success">${clips.length} ready</span>
    </div>
    <div class="rows">
      ${clips.length === 0 ? '<div class="empty">No drafts yet.</div>' : clips.map(renderDraft).join("")}
    </div>
  </section>
`

const renderDraft = (clip: ApiClipDraft): string => `
  <article class="draft-row">
    <div>
      <strong>${escapeHtml(clip.hook)}</strong>
      <span>${escapeHtml(clip.outputPath)}</span>
    </div>
    <code>${escapeHtml(clip.ffmpegCommand)}</code>
  </article>
`

const renderStage = (
  candidate: ApiCandidate | undefined,
  channel: ApiChannel | undefined,
  clips: readonly ApiClipDraft[],
): string => {
  const latest = clips[0]
  const hook = latest?.hook ?? candidate?.title ?? "Select a moment"
  const caption = latest?.caption ?? candidate?.quote ?? "Awaiting clip signal"
  const tags = latest?.hashtags ?? ["#kickstreaming", "#shorts", "#boxing"]
  return `
    <aside class="stage">
      <div class="phone-preview" aria-label="Vertical clip preview">
        <img src="/stream-stage.svg" alt="" />
        <div class="preview-overlay">
          <span>@${escapeHtml(channel?.slug ?? "deenthegreat")}</span>
          <strong>${escapeHtml(hook)}</strong>
          <p>${escapeHtml(caption)}</p>
          <small>${tags.map(escapeHtml).join(" ")}</small>
        </div>
      </div>
      <form class="draft-form" data-form="draft">
        <label>
          <span class="field-label">Hook</span>
          <input name="hook" value="${escapeHtml(hook)}" ${candidate ? "" : "disabled"} required />
        </label>
        <label>
          <span class="field-label">Caption</span>
          <input name="caption" value="${escapeHtml(caption.toUpperCase())}" ${candidate ? "" : "disabled"} required />
        </label>
        <label>
          <span class="field-label">Hashtags</span>
          <input name="hashtags" value="${tags.map(escapeHtml).join(" ")}" ${candidate ? "" : "disabled"} required />
        </label>
        <button class="button primary" type="submit" ${candidate ? "" : "disabled"}>Draft clip</button>
      </form>
    </aside>
  `
}

const getSelectedCandidate = (
  state: ApiAppState,
  selectedCandidateId: string | undefined,
): ApiCandidate | undefined => {
  if (selectedCandidateId === undefined) {
    return state.candidates[0]
  }
  return state.candidates.find((candidate) => candidate.id === selectedCandidateId)
}
