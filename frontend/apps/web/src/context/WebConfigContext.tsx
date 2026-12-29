import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

import { fetchWebConfig } from '@beecount/api-client'

export interface WebConfigState {
  projectPartnershipsEnabled: boolean
  aiDomesticOnly: boolean
}

const WebConfigContext = createContext<WebConfigState>({
  projectPartnershipsEnabled: false,
  aiDomesticOnly: false,
})

export function WebConfigProvider({ children }: { children: ReactNode }) {
  const [projectPartnershipsEnabled, setProjectPartnershipsEnabled] = useState(false)
  const [aiDomesticOnly, setAiDomesticOnly] = useState(false)

  useEffect(() => {
    let active = true
    fetchWebConfig()
      .then((config) => {
        if (!active) return
        setProjectPartnershipsEnabled(config.project_partnerships_enabled === true)
        setAiDomesticOnly(config.ai_domestic_only === true)
      })
      .catch(() => {
        // 旧版 / 不可用的后端保持默认开关，不阻塞记账和配置。
      })
    return () => { active = false }
  }, [])

  return (
    <WebConfigContext.Provider value={{ projectPartnershipsEnabled, aiDomesticOnly }}>
      {children}
    </WebConfigContext.Provider>
  )
}

export function useWebConfig() {
  return useContext(WebConfigContext)
}
