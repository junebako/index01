const encoder = new TextEncoder()

export function verifyBearerToken(authorizationHeader: string | undefined, expected: string): boolean {
  if (!authorizationHeader || !expected) return false

  const match = /^Bearer (.+)$/.exec(authorizationHeader)
  if (!match) return false

  const given = encoder.encode(match[1])
  const want = encoder.encode(expected)
  if (given.byteLength !== want.byteLength) return false

  return crypto.subtle.timingSafeEqual(given, want)
}
