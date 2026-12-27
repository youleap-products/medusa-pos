# POS verification

Run from the repository root in a disposable checkout with Node 24 and Python 3.11+. Use synthetic data only.

```sh
npm ci --ignore-scripts --no-audit --no-fund
EXPO_PUBLIC_PAYMENT_PROVIDER=mock npm test -- --runInBand
node node_modules/typescript/bin/tsc --noEmit
python3 verification/verify.py --benchmark
```

The last command collects offline engine, sync, crash recovery, staff identity, checkout, documents, the practice gateway and Windows shell contract tests. The benchmark exercises 100,000 synthetic variants. The encrypted group requires the desktop package's native SQLCipher binding built for the active Node ABI. Install the locked dependencies inside desktop on the isolated test machine to enable that group. A missing binding is reported as blocked. Requested failures, observed coverage gaps and blocked groups return a nonzero status.

Optional browser run on a dedicated Linux x64 machine with Docker, iproute2, curl, Chromium at /usr/bin/chromium and Python Playwright installed. Follow [practice setup](../practice/README.md) to produce the Web export and image. Use `python3 verification/verify.py --benchmark --browser` with ports 19971–19973 free. It tests a fixture-only split sale and probes opening a new document offline. A successful connected checkout does not prove offline startup.

Each run creates an ignored runs/&lt;UTC timestamp&gt;/evidence.json with the source revision, working tree state, group results and log hashes. Preserve raw evidence locally and summarize sanitized results in the [Claude report](CLAUDE-REPORT.md). See [assignment](CLAUDE-HANDOFF.md), [scenario matrix](scenarios.json) and [plan](PLAN-HE.md).
