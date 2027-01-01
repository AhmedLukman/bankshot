import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const stamp = 'build/bankshot.json'
const installed = 'node_modules/.bankshot-lock'
const config = [
  'index.html',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'tsconfig.server.json',
  'vite.config.ts',
]

function lockDigest(root) {
  return createHash('sha256')
    .update(readFileSync(join(root, 'package-lock.json')))
    .digest('hex')
}

// Record only after npm ci succeeds. A manual build can use outdated dependencies.
export function recordInstall(root = '.') {
  writeFileSync(join(root, installed), lockDigest(root))
}

export function dependenciesCurrent(root = '.') {
  try {
    if (readFileSync(join(root, installed), 'utf8') !== lockDigest(root)) return false
    const { dependencies, devDependencies } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    return Object.keys({ ...dependencies, ...devDependencies }).every((name) =>
      existsSync(join(root, 'node_modules', name, 'package.json')),
    )
  } catch {
    return false
  }
}

function files(root, directory) {
  const base = join(root, directory)
  return readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
}

// Hash paths as well as contents so a rename, deletion or restored timestamp
// cannot leave the Windows launcher serving an older client or server.
function fingerprint(root) {
  const inputs = [
    ...config.map((name) => join(root, name)),
    ...files(root, 'src'),
    ...files(root, 'public'),
    ...files(root, 'scripts'),
  ]
  const hash = createHash('sha256')
  for (const name of inputs.sort()) {
    const data = readFileSync(name)
    hash
      .update(name)
      .update('\0' + data.length + '\0')
      .update(data)
  }
  return hash.digest('hex')
}

export function beginBuild(root = '.') {
  // An interrupted build may already have replaced part of the previous output.
  rmSync(join(root, stamp), { force: true })
  return fingerprint(root)
}

export function recordBuild(source, root = '.') {
  if (source !== fingerprint(root)) {
    throw new Error('Source files changed during the build. Run the build again before starting Bankshot.')
  }
  const outputs = [...files(root, 'dist'), ...files(root, 'build')].filter((name) => name !== join(root, stamp))
  writeFileSync(join(root, stamp), JSON.stringify({ source, outputs }))
}

export function buildCurrent(root = '.') {
  try {
    const { source, outputs } = JSON.parse(readFileSync(join(root, stamp), 'utf8'))
    return source === fingerprint(root) && outputs.every((name) => existsSync(name))
  } catch {
    return false
  }
}

if (process.argv[2] === '--installed') recordInstall()
if (process.argv[2] === '--check') process.exitCode = !dependenciesCurrent() ? 2 : buildCurrent() ? 0 : 1
