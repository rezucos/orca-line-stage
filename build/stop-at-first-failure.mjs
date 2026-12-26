// Runs test files and stops as soon as one test fails. For build/mutation.sh, where one failure is enough
// to know that the tests have noticed the broken code.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A stopped test cannot clean up after itself, and a profile of Chrome is large. So every run has its own
// folder for temporary files.
const temp = mkdtempSync(join(tmpdir(), 'run-'))

const tests = spawn('node', ['--test', '--test-reporter=tap', ...process.argv.slice(2)], {
  detached: true, // gives it a process group
  env: { ...process.env, TMPDIR: temp },
  stdio: ['ignore', 'pipe', 'inherit'],
})
let output = ''

function stop(exitCode) {
  try {
    process.kill(-tests.pid, 'SIGKILL') // the whole group, Chrome too
  } catch {
    // everything has ended already
  }
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  process.exit(exitCode)
}

tests.stdout.on('data', (data) => {
  output += data
  const failure = output.match(/^\s*not ok .*$/m)
  if (!failure) return
  console.log(output)
  stop(1)
})
tests.on('exit', (code) => stop(code ?? 1))
process.on('SIGTERM', () => stop(1))
