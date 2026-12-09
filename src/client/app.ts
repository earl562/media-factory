import type { ApiAppState } from "../domain/api-schema"
import {
  ApiRequestError,
  addChannelRequest,
  draftClipRequest,
  exportPackageRequest,
  getState,
  runSampleScanRequest,
} from "./api"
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
