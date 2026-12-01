import {
  MAX_CHARGE_USD,
  WAIT_SECS,
  assertBackfillCanStart,
  planBackfill,
  startBackfillRuns,
  type BackfillPlan,
} from '../apps/api/src/services/apify-backfill.js'

// One-time Apify backfill: starts four Actor runs, 50 items each. It never reads
// dataset items, never imports jobs, and never touches SQLite or Qdrant.
const FLAGS = new Set(['--execute', '--wait'])

function describe(error: unknown): string {
  // Our own messages are safe; API errors can carry run details, so keep them short.
  const message = error instanceof Error ? error.message : String(error)
  return message.length > 200 ? `${message.slice(0, 200)}...` : message
}

function printPlan(plan: BackfillPlan): void {
  console.log(
    `Apify backfill plan: ${plan.entries.length} runs, ${plan.itemCap} items each. Nothing was started.`,
  )
  console.log(`Per-run charge cap: $${MAX_CHARGE_USD.toFixed(2)} (maxTotalChargeUsd)`)
  console.log(
    `Charge-cap support: ${plan.chargeCap.supported ? 'yes' : 'NO'} ` +
      `(apify-client ${plan.chargeCap.sdkVersion ?? 'version unknown'}, ` +
      `needs >= ${plan.chargeCap.requiredSdkVersion})`,
  )
  console.log('')

  for (const entry of plan.entries) {
    console.log(`${entry.source} actor=${entry.actorId}`)
    console.log(`  input: ${JSON.stringify(entry.input)}`)
    console.log(
      `  items: ${entry.itemCap}  estimated max cost: $${entry.estimatedMaxCostUsd.toFixed(4)}`,
    )
  }

  console.log('')
  console.log(
    `Total estimated max across ${plan.entries.length} runs: ` +
      `$${plan.totalEstimatedMaxCostUsd.toFixed(4)}`,
  )
  if (!plan.chargeCap.supported) {
    console.log('Execution is refused: this SDK cannot carry the per-run charge cap.')
  }
  if (plan.overBudget.length > 0) {
    console.log(`Execution is refused: over cap for ${plan.overBudget.join(', ')}.`)
  }
  console.log('')
  console.log('To run the backfill, only after explicit approval:')
  console.log('  pnpm backfill:jobs -- --execute')
  console.log(`Add --wait to block on each run (up to ${WAIT_SECS}s) and print its dataset ID.`)
}

async function main(): Promise<number> {
  const args = process.argv.slice(2)
  const unknown = args.filter((arg) => !FLAGS.has(arg))
  if (unknown.length > 0) {
    console.error(`Unknown argument(s): ${unknown.join(', ')}. Supported: --execute, --wait.`)
    return 1
  }

  const execute = args.includes('--execute')
  const wait = args.includes('--wait')
  if (wait && !execute) {
    console.error('--wait only applies to a real run; add --execute.')
    return 1
  }

  if (!execute) {
    const plan = planBackfill()
    printPlan(plan)
    try {
      assertBackfillCanStart(plan)
      return 0
    } catch {
      return 1
    }
  }

  const plan = planBackfill()
  assertBackfillCanStart(plan)

  console.log(
    `Starting ${plan.entries.length} Actor runs, $${MAX_CHARGE_USD.toFixed(2)} per-run cap, ` +
      `${plan.itemCap} items each.`,
  )

  const runs = await startBackfillRuns({
    wait,
    onStarted: (run) => {
      const cost = run.usageTotalUsd === null ? '' : ` cost=$${run.usageTotalUsd.toFixed(4)}`
      console.log(
        `${run.source}: run=${run.runId} dataset=${run.datasetId} status=${run.status}${cost}`,
      )
    },
  })

  console.log('')
  for (const run of runs) {
    console.log(`${run.source}: dataset=${run.datasetId}`)
  }
  if (runs.some((run) => run.status !== 'SUCCEEDED')) {
    console.log('At least one run has not succeeded; check its status before importing.')
  }
  console.log('Imports are a separate, explicitly approved step.')
  return 0
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((error) => {
    console.error(`Apify backfill failed: ${describe(error)}`)
    process.exitCode = 1
  })
