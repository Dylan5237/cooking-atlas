# Champion Loop offline evaluation

The suite exercises the 12 household scenarios in [Champion Loop §5](../docs/CHAMPION_LOOP_SPEC.md#5-固定评估集). It uses the local memory compiler, weekly planner, and shopping engine with a fixed five-person household and four weeks of events.

## Run

Install the workspace dependencies once with `npm install --ignore-scripts --no-audit --no-fund` if `node_modules` is absent. Then run either command from the repository root.

```sh
npx tsx eval/run.ts
npm run eval:champion
```

The run uses local packages and makes no network or model calls. It replaces [report.json](./report.json) and [report.md](./report.md) on every run. The reports include the inputs, assertions, observed outcomes, and failure reasons. The command returns exit code 1 if any scenario fails. Commit both reports after a verified run alongside changes to the suite.

## Add a scenario

1. Add a `Scenario` entry with a stable ID, a plain-language input summary, and a title in [scenarios.ts](./scenarios.ts). Reuse [fixtures.ts](./fixtures.ts) or add dated, explicit fixture data there.
2. Call the public engines and use `check` to assert the expected household outcome. Give each check a failure reason with the relevant actual values. Include a control or a known quantity when that helps establish the outcome independently.
3. Return the observed values needed to understand the result. Keep the memory clock, dates, and comparison data fixed. Omit transient values such as the standalone shopping builder's generated IDs and timestamps.

The scenarios pass the compiler's public brief into planner inputs. The suspected allergy check uses the compiler's pending label and the planner's recipe eligibility. The confirmation scenario builds daily `MealPlan` snapshots from the chosen weekly items and compares their shopping result with the weekly preview. These are offline engine boundaries. UI presentation and persistence need integration coverage.
