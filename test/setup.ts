// Test requests behave like a browser (fetch's default redirect: 'follow') for the permanent stay-URL redirect:
// a 301 to /stay/<public URL> is followed once, with the same environment. Pass { redirect: 'manual' } to see the 301.
// Hono's `request` is an instance field, so it is wrapped on each app when routes are mounted on it.
import { Hono } from 'hono'

const route = Hono.prototype.route
Hono.prototype.route = function (this: any, ...args: any[]) {
  const out = (route as any).apply(this, args)
  if (!this.__followsStayRedirects) {
    this.__followsStayRedirects = true
    const request = this.request
    this.request = (input: any, init?: any, env?: any, ctx?: any) => {
      const res = request(input, init, env, ctx)
      if (init?.redirect === 'manual') return res
      const follow = (r: Response) => {
        const loc = r.headers.get('location')
        if (r.status !== 301 || !loc || !/^\/stay\//.test(loc)) return r
        const base = input instanceof Request ? input.url : /^https?:/.test(String(input)) ? String(input) : 'http://localhost/'
        return request(new URL(loc, base).href, init, env, ctx)
      }
      return res instanceof Promise ? res.then(follow) : follow(res)
    }
  }
  return out
} as any
