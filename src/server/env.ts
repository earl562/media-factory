type EnvKey = "KICK_ACCESS_TOKEN" | "PORT"

export const readEnv = (key: EnvKey): string | undefined => Bun.env[key]
