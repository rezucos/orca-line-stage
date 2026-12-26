// Puts the results of all runs of build/mutation.sh into one page: join-reports.mjs <page> <results>...
import { readFileSync } from 'node:fs'
// Stryker has no public way to make its page from saved results. Its version is fixed in mutation.sh.
import { HtmlReporter } from '../node_modules/@stryker-mutator/core/dist/src/reporters/html-reporter.js'

const [page, ...resultFiles] = process.argv.slice(2)
const results = resultFiles.map((file) => JSON.parse(readFileSync(file, 'utf8')))

const joined = {
  ...results[0],
  files: Object.assign({}, ...results.map((result) => result.files)),
  testFiles: Object.assign({}, ...results.map((result) => result.testFiles)),
}

const log = { debug() {}, info() {} }
const reporter = new HtmlReporter({ htmlReporter: { fileName: page } }, log)
reporter.onMutationTestReportReady(joined)
await reporter.wrapUp()
