import { Agent as HttpAgent, request as httpRequest, type IncomingMessage } from 'node:http'
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https'
import { Readable } from 'node:stream'
import { DOWNLOAD_MAX_PARTS } from './constants'

// One socket per request: a shared pooled connection would serialize the ranges that work around per-connection throttling.
const agents = {
  'http:': new HttpAgent({ keepAlive: false, maxSockets: DOWNLOAD_MAX_PARTS + 1 }),
  'https:': new HttpsAgent({ keepAlive: false, maxSockets: DOWNLOAD_MAX_PARTS + 1 })
}

/** A minimal GET-only fetch over node:http(s) with dedicated sockets, following up to three redirects. */
export const streamFetch: typeof fetch = async (input, init) => {
  let url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
  const headers = Object.fromEntries(new Headers(init?.headers))
  const signal = init?.signal ?? undefined
  for (let redirects = 0; ; redirects++) {
    const message = await get(url, headers, signal)
    const location = message.headers.location
    if (message.statusCode && message.statusCode >= 300 && message.statusCode < 400 && location && redirects < 3) {
      message.resume()
      url = new URL(location, url)
      continue
    }
    const responseHeaders = new Headers()
    for (const [key, value] of Object.entries(message.headers)) {
      if (value !== undefined) responseHeaders.set(key, Array.isArray(value) ? value.join(', ') : value)
    }
    const body = Readable.toWeb(message) as ReadableStream<Uint8Array>
    const response = new Response(body, { status: message.statusCode ?? 0, headers: responseHeaders })
    Object.defineProperty(response, 'url', { value: url.href })
    return response
  }
}

function get(url: URL, headers: Record<string, string>, signal: AbortSignal | undefined) {
  const agent = agents[url.protocol as keyof typeof agents]
  if (!agent) return Promise.reject(new Error(`Unsupported protocol ${url.protocol}`))
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest
  return new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(url, { agent, headers, signal }, resolve)
    req.on('error', reject)
    req.end()
  })
}
