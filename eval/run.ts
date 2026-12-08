import {writeFileSync} from 'node:fs'
import {family, fourWeekEvents, memoryAsOf, recipes, weekStart} from './fixtures'
import {scenarios} from './scenarios'
import type {Scenario} from './scenarios'

function run(scenario: Scenario) {
  const checks: {assertion: string; passed: boolean; failureReason: string | null}[] = []
  let observed: Record<string, unknown> = {}
  let error: string | undefined
  try {
    observed = scenario.evaluate((assertion, passed, failureReason) => {
      checks.push({assertion, passed, failureReason: passed ? null : failureReason || assertion})
    })
    if (!checks.length) error = 'The scenario did not evaluate any assertions.'
  } catch (cause) {
    error = `Scenario threw: ${cause instanceof Error ? cause.message : String(cause)}`
  }

  const failureReason = [error, ...checks.map(check => check.failureReason)].filter(Boolean).join(' ') || null
  return {
    id: scenario.id,
    title: scenario.title,
    input: scenario.input,
    status: failureReason ? 'FAIL' : 'PASS',
    checks,
    observed,
    failureReason,
  }
}

const results = scenarios.map(run)
const failed = results.filter(result => result.status === 'FAIL')
const summary = {total: results.length, passed: results.length - failed.length, failed: failed.length}
const fixture = {family: family.name, members: family.members.length, recipes: recipes.length,
  memoryEvents: fourWeekEvents.length, memoryAsOf, weekStart}
const summaryLine = `${summary.passed}/${summary.total} passed (${summary.failed} failed)`

function markdownValue(value: unknown): string {
  const serialized = JSON.stringify(value) ?? 'missing'
  return serialized.includes('`') ? `\`\` ${serialized} \`\`` : `\`${serialized}\``
}

const markdown = [
  '# Champion Loop evaluation',
  '',
  `**${summaryLine}**`,
  '',
  `The fixture uses ${fixture.family}, ${fixture.members} members, ${fixture.recipes} recipes, and ${fixture.memoryEvents} events over four weeks.`,
  `Memory is compiled as of ${fixture.memoryAsOf}. The planned week starts ${fixture.weekStart}.`,
  '',
  ...results.flatMap((result, index) => [
    `## ${index + 1}. ${result.title} — ${result.status}`,
    '',
    result.input,
    '',
    ...result.checks.map(check => `- **${check.passed ? 'PASS' : 'FAIL'}** ${check.assertion}${check.failureReason ? ` ${check.failureReason}` : ''}`),
    '',
    ...Object.entries(result.observed).map(([key, value]) => `- \`${key}\` = ${markdownValue(value)}`),
    ...(result.failureReason ? ['', `**Failure reason** ${result.failureReason}`] : []),
    '',
  ]),
].join('\n')

writeFileSync(new URL('./report.json', import.meta.url), JSON.stringify({fixture, summary, scenarios: results}, null, 2) + '\n')
writeFileSync(new URL('./report.md', import.meta.url), markdown)

console.log(`Champion Loop evaluation: ${summaryLine}`)
for (const result of failed) console.log(`FAIL ${result.id}: ${result.failureReason}`)
console.log('Reports: eval/report.json, eval/report.md')
if (failed.length) process.exitCode = 1
