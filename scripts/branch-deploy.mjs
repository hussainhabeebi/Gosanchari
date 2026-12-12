// Non-production branch deploy command for Cloudflare Workers Builds.
//
// Cloudflare sometimes runs the "non-production branch" deploy command for pushes to main. Set that command in
// Cloudflare (Settings → Build → non-production branch deploy command) to `npm run deploy:branch`:
//   - on main (WORKERS_CI_BRANCH=main) it runs the normal production deploy (scripts/deploy.mjs, unchanged);
//   - on any other branch it only checks that the Worker builds (wrangler deploy --dry-run) and deploys nothing.
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export const PRODUCTION_BRANCH = 'main'

/** The command to run for a build of `branch`. Anything but main never deploys. */
export function commandFor(branch) {
  return branch === PRODUCTION_BRANCH
    ? ['node', ['scripts/deploy.mjs']]
    : ['npx', ['wrangler', 'deploy', '--dry-run']]
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const branch = (process.env.WORKERS_CI_BRANCH ?? '').trim()
  const [cmd, args] = commandFor(branch)
  console.log(branch === PRODUCTION_BRANCH ? `▶ Branch ${branch}: production deploy` : `▶ Branch "${branch || 'unknown'}": build check only, nothing is deployed`)
  const r = spawnSync(cmd, args, { stdio: 'inherit', env: process.env })
  process.exitCode = r.status ?? 1
}
