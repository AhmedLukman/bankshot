import { execSync } from 'node:child_process'
import { beginBuild, recordBuild } from './build-state.mjs'

const source = beginBuild()
execSync('npm run check && vite build && tsc -p tsconfig.server.json', { stdio: 'inherit' })
await import('./pack.mjs')
recordBuild(source)
