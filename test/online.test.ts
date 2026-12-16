import { describe, expect, it } from 'vitest'
import { browserUserAgent, hasOnline, isBlockedTracker, staysInOnlineWindow } from '../shared/online'

describe('hasOnline', () => {
  it('is only offered for claude', () => {
    expect(hasOnline('claude')).toBe(true)
    expect(hasOnline('opencode')).toBe(false)
    expect(hasOnline('pi')).toBe(false)
  })
})

describe('staysInOnlineWindow', () => {
  it('keeps claude.ai and sign-in pages in the window', () => {
    expect(staysInOnlineWindow('https://claude.ai/code')).toBe(true)
    expect(staysInOnlineWindow('https://claude.ai/code/session_01abc')).toBe(true)
    expect(staysInOnlineWindow('https://accounts.google.com/o/oauth2/auth?x=1')).toBe(true)
    expect(staysInOnlineWindow('https://appleid.apple.com/auth/authorize')).toBe(true)
    expect(staysInOnlineWindow('https://github.com/login/oauth/authorize?client_id=x')).toBe(true)
    expect(staysInOnlineWindow('https://github.com/apps/claude/installations/new')).toBe(true)
  })

  it('sends everything else to the system browser', () => {
    expect(staysInOnlineWindow('https://github.com/acme/app/pull/12')).toBe(false)
    expect(staysInOnlineWindow('https://github.com/apps/claudeish')).toBe(false)
    expect(staysInOnlineWindow('https://github.com/loginx')).toBe(false)
    expect(staysInOnlineWindow('https://example.com')).toBe(false)
    expect(staysInOnlineWindow('https://claude.ai.evil.com/')).toBe(false)
    expect(staysInOnlineWindow('http://claude.ai/code')).toBe(false)
    expect(staysInOnlineWindow('file:///C:/x')).toBe(false)
    expect(staysInOnlineWindow('not a url')).toBe(false)
  })
})

describe('browserUserAgent', () => {
  it('drops the Electron and app tokens', () => {
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) tri-agent/0.2.0 Chrome/130.0.6723.191 Electron/33.4.11 Safari/537.36'
    expect(browserUserAgent(ua)).toBe('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.191 Safari/537.36')
  })
})

describe('isBlockedTracker', () => {
  it('blocks analytics and chat widgets', () => {
    expect(isBlockedTracker('https://www.googletagmanager.com/gtm.js?id=x')).toBe(true)
    expect(isBlockedTracker('https://cdn.segment.com/analytics.js')).toBe(true)
    expect(isBlockedTracker('https://widget.intercom.io/widget/abc')).toBe(true)
  })

  it('leaves claude.ai, sign-in, payments and checks alone', () => {
    expect(isBlockedTracker('https://claude.ai/api/organizations')).toBe(false)
    expect(isBlockedTracker('https://accounts.google.com/gsi/client')).toBe(false)
    expect(isBlockedTracker('https://js.stripe.com/v3/')).toBe(false)
    expect(isBlockedTracker('https://challenges.cloudflare.com/turnstile/v0/api.js')).toBe(false)
    expect(isBlockedTracker('https://notsegment.com/x')).toBe(false)
    expect(isBlockedTracker('not a url')).toBe(false)
  })
})
