import type { MiddlewareHandler } from 'hono'

const HTML_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ')

const OTHER_CSP = "default-src 'none'; frame-ancestors 'none'"

/** Headers for every Worker response. Static assets get theirs from public/_headers. */
export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next()
  const html = c.res.headers.get('Content-Type')?.startsWith('text/html') ?? false
  c.res.headers.set('Content-Security-Policy', html ? HTML_CSP : OTHER_CSP)
  c.res.headers.set('X-Content-Type-Options', 'nosniff')
  c.res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
}
