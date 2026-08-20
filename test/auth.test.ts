import { describe, it, expect } from 'vitest'
import { verifyBearerToken } from '../src/auth'

describe('verifyBearerToken', () => {
  it('一致すれば true', () => {
    expect(verifyBearerToken('Bearer secret', 'secret')).toBe(true)
  })

  it('値が違えば false', () => {
    expect(verifyBearerToken('Bearer wrong!', 'secret')).toBe(false)
  })

  it('長さが違っても例外を投げずに false', () => {
    expect(verifyBearerToken('Bearer s', 'secret')).toBe(false)
  })

  it('ヘッダがなければ false', () => {
    expect(verifyBearerToken(undefined, 'secret')).toBe(false)
  })

  it('Bearer 以外のスキームなら false', () => {
    expect(verifyBearerToken('Basic secret', 'secret')).toBe(false)
  })

  it('期待値が空文字なら常に false', () => {
    expect(verifyBearerToken('Bearer ', '')).toBe(false)
  })
})
