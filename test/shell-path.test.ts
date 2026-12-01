import { describe, expect, it } from 'vitest'
import { extractMarked, mergePaths } from '../electron/shell-path'

describe('extractMarked', () => {
  it('finds the value between markers despite surrounding noise', () => {
    expect(extractMarked('motd\n__M__/a:/b__M__\n', '__M__')).toBe('/a:/b')
  })

  it('returns null when markers are missing or empty', () => {
    expect(extractMarked('nothing', '__M__')).toBeNull()
    expect(extractMarked('__M__/a', '__M__')).toBeNull()
    expect(extractMarked('__M____M__', '__M__')).toBeNull()
  })
})

describe('mergePaths', () => {
  it('puts shell entries first and de-duplicates', () => {
    expect(mergePaths('/opt/homebrew/bin:/usr/bin', '/usr/bin:/bin')).toBe('/opt/homebrew/bin:/usr/bin:/bin')
  })

  it('handles an empty inherited PATH', () => {
    expect(mergePaths('/a:/b')).toBe('/a:/b')
  })
})
