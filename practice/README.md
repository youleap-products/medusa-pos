# Practice register and Migrationtest

This profile builds Products and Scan from the Expo sources. A loopback gateway authenticates to the catalog and reads channels, locations, variants, prices and stock. Only authentication uses an upstream POST. The selected variant is rechecked before creating a practice item in a disposable Medusa instance. All orders, payments and stock changes stay there. Use one SKU per cart, up to three units and ₪3,000. No terminal or provider is required.

Use Linux x64, Node 24, Python 3.11+, Bash and Docker in a dedicated checkout. The disposable container expects a writable transfer directory for UID 1000. Run these commands at the repository root.

```sh
npm ci --ignore-scripts --no-audit --no-fund
bash practice/build-web.sh
docker build -t youleap-pos-practice:local practice
python3 verification/verify.py --browser
```

See [verification](../verification/README.md) for additional dependencies. The browser suite manages a separate fixture session. For an interactive test, first ensure the ports and container name are free. Start a fresh session with these commands.

```sh
mkdir -m 700 practice/gateway/transfer &&
docker run --rm -d --name pos-practice-local --read-only --user 1000:1000 \
  --tmpfs /lab:rw,exec,size=192m,mode=0700,uid=1000,gid=1000 \
  --tmpfs /tmp:rw,size=32m,mode=1777 \
  --publish 127.0.0.1:19886:19883 \
  --mount "type=bind,src=$PWD/practice/gateway/transfer,dst=/transfer" \
  youleap-pos-practice:local
```

After the local API at `http://127.0.0.1:19886/health` returns OK, run `node practice/gateway/fixture.cjs` and `node practice/gateway/server.cjs` in separate terminals. Open `http://127.0.0.1:19885/local`. Open a shift in Settings, then choose Products. For fixtures use `clerk-fixture@example.invalid` and `fixture-only`. Select the fixture channel and stock location. Search for `MIG-TEST-149` or scan `7290000000149`. The fixture has five available units. A sample split is ₪50 cash and ₪99.90 simulated card.

For an authorized **Web-only** read-only catalog session, omit the fixture process and explicitly start the gateway with `POS_CATALOG_FIXTURE=0 node practice/gateway/server.cjs`. Use only an approved test account on the dedicated loopback origin. Avoid browser recordings in this mode. The catalog grant is in memory. Do not commit local state, exported bundles, credentials or database files.

For the [Windows host](../windows/README.md), build with `POS_MIGRATION_BUILD=0 bash practice/build-web.sh` in its own checkout and run `POS_PREVIEW_PORT=19993 node practice/gateway/server.cjs` against the local practice container. Keep the default fixture setting.

At the end stop only the processes and container created for this session. Discard the disposable checkout including its transfer directory and browser profile. The database is in tmpfs and does not survive container removal.
