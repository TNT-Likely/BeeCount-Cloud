import { publicGet } from './http'

export interface WebConfig {
  project_partnerships_enabled: boolean
  ai_domestic_only?: boolean
}

export function fetchWebConfig(): Promise<WebConfig> {
  return publicGet<WebConfig>('/web-config')
}
