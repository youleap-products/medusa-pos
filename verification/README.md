# POS verification

Run from the repository root in a disposable checkout with Node 24 and Python 3.11+. Use synthetic data only.

```sh
npm ci --ignore-scripts --no-audit --no-fund
(cd desktop && npm ci)
bash verification/build-image.sh            # optional argument: an extra CA certificate for a proxy
python3 verification/verify.py --all
python3 verification/coverage_map.py verification/runs/<run>/evidence.json
```

Without flags, verify.py runs the component groups, worker identity, offline acceptance and the self-check. Add `--unit` (Jest and TypeScript), `--electron`, `--browser` or `--benchmark` as needed. Timed groups run alone, the rest share the machine.

| Path | What it proves |
|---|---|
| `tests/offline-acceptance.test.cjs` | No network, lost replies, SIGKILL at every SQL statement, full disk, 10,000 pending events, expiry, clock, two registers |
| `tests/employees.test.cjs` | Assignment, PIN, lockout, worker switch and manager approval, sent directly to the server and engine |
| `electron/run.sh <dir>` | The real Electron register in a namespace that has only loopback |
| `web/flows.py` | Browser journeys by role and name, each checked against the synthetic database |
| `web/extended.py` | Catalog, sizes, stock, VAT, two-window basket handoff, login and logout, setup, refunds, order search, cash difference |
| `mutations.cjs` | Breaks eight rules in temporary copies and requires a check to notice each one |
| `coverage.json`, `coverage_map.py` | Feature map. [COVERAGE-HE.md](COVERAGE-HE.md) is generated from it and from the evidence |

## Prerequisites

- Component groups: Node 24, Python 3.11+. The encrypted checks need the native SQLCipher binding from `desktop/`. Network and disk faults need Linux user namespaces (`unshare`).
- Electron: the runtime installed in `desktop/`, Xvfb, iproute2, dbus-run-session, gnome-keyring and Playwright for Node reachable through `NODE_PATH`. It runs with `--no-sandbox`, so the Chromium sandbox is not covered.
- Browser: Docker, iproute2, curl, Chromium at /usr/bin/chromium, Python Playwright, the Web export and image from the [practice setup](../practice/README.md), and ports 19971-19973 and 19981-19983 free. Two stacks run side by side, each from a private copy of the gateway. One suite alone: `POS_QA_FLOW=tax bash verification/run-browser.sh <existing dir> verification/web/extended.py`.

## Results

Each run creates an ignored `runs/<UTC timestamp>/`. `evidence.json` holds the revision, machine, command, every check with expected and observed results, duration, hashes and next action, and a status for each scenario in each environment. `summary.md` is the same in short form.

| Status | Meaning |
|---|---|
| `passed_fixture` | Passed with synthetic data in the named environment. It never closes a device, provider or release gate |
| `failed` | The product or the check broke |
| `gap_observed` | The check ran and proved that the requirement is not met |
| `blocked` | A prerequisite is missing. Runners report it with exit code 75 |
| `observed` | A measurement without a verdict |
| `not_run` | Not executed, with a condition to continue |

verify.py exits with 1 when any group failed, was blocked or showed a gap. Keep raw evidence local and publish only sanitized results in the [Claude report](CLAUDE-REPORT.md). See [assignment](CLAUDE-HANDOFF.md), [scenario matrix](scenarios.json) and [plan](PLAN-HE.md).
