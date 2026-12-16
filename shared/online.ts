// "Online" runs an agent in its provider's cloud instead of on this PC.
// Only Claude Code has one today (Claude Code on the web, claude.ai/code).
// Its CLI can start a cloud session and queue messages into it, but can't
// read the replies back, so tri-agent shows claude.ai/code itself.

import type { AgentId } from './chat'

export const ONLINE_URL: Partial<Record<AgentId, string>> = {
  claude: 'https://claude.ai/code',
}

/** Why an agent has no Online option, shown in the launcher. */
export const NO_ONLINE_REASON: Partial<Record<AgentId, string>> = {
  opencode: "opencode has no cloud of its own; it runs on this PC only",
  pi: "pi has no cloud of its own; it runs on this PC only",
}

export function hasOnline(agent: AgentId): boolean {
  return !!ONLINE_URL[agent]
}

function parse(url: string): URL | null {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' ? u : null
  } catch {
    return null
  }
}

const isHost = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`)

// GitHub pages that are part of connecting GitHub to claude.ai (sign-in,
// OAuth consent, installing the Claude GitHub App). They have to run in the
// online window so the redirect back lands in the claude.ai sign-in.
const GITHUB_AUTH_PATHS = ['/login', '/session', '/sessions/', '/apps/claude', '/installations/', '/settings/installations', '/settings/connections/applications']

/**
 * Pages that open inside the online window: claude.ai itself and the
 * sign-in pages it sends you through. Everything else (a pull request link,
 * docs...) opens in the system browser.
 */
export function staysInOnlineWindow(url: string): boolean {
  const u = parse(url)
  if (!u) return false
  const host = u.hostname.toLowerCase()
  if (isHost(host, 'claude.ai') || isHost(host, 'claude.com') || isHost(host, 'anthropic.com')) return true
  if (host === 'accounts.google.com' || host === 'appleid.apple.com') return true
  if (host === 'github.com') {
    return GITHUB_AUTH_PATHS.some((p) => u.pathname === p || u.pathname.startsWith(p.endsWith('/') ? p : `${p}/`))
  }
  return false
}

// Analytics, ad pixels and support-chat widgets. Each loads scripts and
// often an iframe (a process of its own), and none is needed to use
// claude.ai. Feature flags, payments, Cloudflare checks and sign-in pages
// are deliberately not on this list.
const TRACKER_DOMAINS = [
  'googletagmanager.com', 'google-analytics.com', 'analytics.google.com', 'doubleclick.net', 'googleadservices.com',
  'segment.com', 'segment.io', 'intercom.io', 'intercomcdn.com', 'intercomassets.com',
  'facebook.net', 'connect.facebook.com', 'hotjar.com', 'hotjar.io', 'bat.bing.com', 'clarity.ms',
  'ads.linkedin.com', 'snap.licdn.com', 'alb.reddit.com', 'redditstatic.com', 'analytics.tiktok.com',
  'fullstory.com', 'amplitude.com', 'mixpanel.com', 'heap.io', 'heapanalytics.com',
]

/** Whether a request from the online window is a tracker that tri-agent blocks to save memory. */
export function isBlockedTracker(url: string): boolean {
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return false
  }
  return TRACKER_DOMAINS.some((d) => isHost(host, d))
}

/** Electron's user agent without the Electron and app tokens, so sign-in pages treat it as Chrome. */
export function browserUserAgent(ua: string): string {
  return ua
    .replace(/\s(?:tri-agent|Electron)\/\S+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}
