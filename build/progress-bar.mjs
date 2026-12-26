// The progress bar of build/mutation.sh, a reporter for Stryker. Its own bar needs a very wide terminal.
import { declareClassPlugin, PluginKind } from '@stryker-mutator/api/plugin'

const BAR_WIDTH = 24

class ProgressBar {
  total = 0
  caught = 0
  missed = 0
  startedAt = 0

  onMutationTestingPlanReady({ mutantPlans }) {
    this.total = mutantPlans.filter((plan) => plan.plan === 'Run').length
    this.startedAt = Date.now()
    this.draw()
  }

  onMutantTested({ status }) {
    if (status === 'Killed' || status === 'Timeout') this.caught++
    else if (status === 'Survived' || status === 'NoCoverage') this.missed++
    else return
    this.draw()
  }

  onMutationTestReportReady() {
    process.stdout.write('\n')
  }

  draw() {
    const done = this.caught + this.missed
    const part = this.total === 0 ? 1 : Math.min(1, done / this.total)
    const filled = Math.round(part * BAR_WIDTH)
    const bar = '█'.repeat(filled) + '░'.repeat(BAR_WIDTH - filled)
    const percent = `${Math.floor(part * 100)}%`.padStart(4)
    const line = `${bar} ${percent}  ${done}/${this.total}  caught ${this.caught}, missed ${this.missed}  ${this.timeLeft(part)}`
    process.stdout.write(`\r\x1b[K${line}`) // over the line before
  }

  timeLeft(part) {
    if (part === 1) return 'done'
    if (part === 0) return ''
    const seconds = ((Date.now() - this.startedAt) / 1000) * (1 / part - 1)
    return seconds < 60 ? '<1 min left' : `~${Math.round(seconds / 60)} min left`
  }
}

export const strykerPlugins = [declareClassPlugin(PluginKind.Reporter, 'progress-bar', ProgressBar)]
