import ky, { HTTPError } from "ky"
import {
  type ApiAppState,
  AppStateSchema,
  CandidateResultSchema,
  ChannelResultSchema,
  ClipDraftResultSchema,
  ExportPackageSchema,
} from "../domain/api-schema"

type AddChannelPayload = {
  readonly displayName: string
  readonly input: string
}

type DraftClipPayload = {
  readonly candidateId: string
  readonly caption: string
  readonly hashtags: readonly string[]
  readonly hook: string
}

const api = ky.create({
  prefixUrl: "/api",
  timeout: 10_000,
})

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = "ApiRequestError"
  }
}

export const getState = async (): Promise<ApiAppState> =>
  AppStateSchema.parse(await api.get("state").json())

export const addChannelRequest = async (payload: AddChannelPayload): Promise<ApiAppState> => {
  try {
    const response = ChannelResultSchema.parse(await api.post("channels", { json: payload }).json())
    return response.state
  } catch (error) {
    throw await toApiError(error)
  }
}

export const runSampleScanRequest = async (): Promise<ApiAppState> => {
  try {
    const response = CandidateResultSchema.parse(await api.post("sample-scan").json())
    return response.state
  } catch (error) {
    throw await toApiError(error)
  }
}

export const draftClipRequest = async (payload: DraftClipPayload): Promise<ApiAppState> => {
  try {
    const result = ClipDraftResultSchema.parse(await api.post("clips", { json: payload }).json())
    switch (result.kind) {
      case "blocked":
        throw new ApiRequestError(409, result.reason)
      case "created":
        return result.state
      default:
        return assertNever(result)
    }
  } catch (error) {
    throw await toApiError(error)
  }
}

export const exportPackageRequest = async (): Promise<string> => {
  const body = ExportPackageSchema.parse(await api.get("export").json())
  return JSON.stringify(body, null, 2)
}

const toApiError = async (error: unknown): Promise<ApiRequestError> => {
  if (error instanceof ApiRequestError) {
    return error
  }
  if (error instanceof HTTPError) {
    const message = await readErrorMessage(error)
    return new ApiRequestError(error.response.status, message)
  }
  if (error instanceof Error) {
    return new ApiRequestError(500, error.message)
  }
  return new ApiRequestError(500, "Unknown API failure")
}

const readErrorMessage = async (error: HTTPError): Promise<string> => {
  const body = await error.response.json().catch((parseError: unknown) => {
    if (parseError instanceof Error) {
      return { error: error.message }
    }
    throw parseError
  })
  if (isErrorPayload(body)) {
    return body.error
  }
  return error.message
}

const isErrorPayload = (value: unknown): value is { readonly error: string } => {
  if (typeof value !== "object" || value === null || !("error" in value)) {
    return false
  }
  return typeof value.error === "string"
}

const assertNever = (value: never): never => {
  throw new Error(`Unhandled variant: ${JSON.stringify(value)}`)
}
