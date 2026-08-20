import { basicAuth } from 'hono/basic-auth'
import type { MiddlewareHandler } from 'hono'
import type { Env } from './types'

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

export const dashboardAuth: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const middleware = basicAuth({
    username: c.env.DASHBOARD_USER,
    password: c.env.DASHBOARD_PASSWORD,
  })
  return middleware(c, next)
}
