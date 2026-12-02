// In-app update state, shared by the main process and the title bar.
export interface UpdateStatus {
  state: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error' | 'unsupported'
  /** Version of the running app. */
  current: string
  /** The newer version, once one is found. */
  version?: string
  percent?: number
  error?: string
}
