// A run counts only if each engine really passed a test: skipping one, or
// running just one, fails the run.
import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter'

const ENGINES = ['chromium', 'webkit']

export default class RequireBothEngines implements Reporter {
  private passed = new Set<string>()

  onTestEnd(test: TestCase, result: TestResult) {
    // A skipped test has the status "skipped", never "passed".
    if (result.status === 'passed') this.passed.add(test.parent.project()?.name ?? '')
  }

  async onEnd(result: FullResult) {
    const missing = ENGINES.filter((engine) => !this.passed.has(engine))
    if (missing.length === 0) return
    console.error(`\nNo test passed in: ${missing.join(', ')}. Both engines must run.`)
    return result.status === 'passed' ? { status: 'failed' as const } : undefined
  }

  printsToStdio() {
    return false
  }
}
