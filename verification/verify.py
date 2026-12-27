#!/usr/bin/env python3
"""Run the synthetic POS verification and capture one evidence file for people, CI and agents.

Component checks always run. Slower proofs are optional: --unit, --benchmark, --electron, --browser, or --all.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import platform
from queue import Queue
import re
import shutil
import subprocess
import sys
import tempfile

import coverage_map

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT.parent
SHELL = ROOT.parent/'windows'
BLOCKED_EXIT = 75  # a missing prerequisite, as opposed to an application failure
NODE_GROUPS = {
    'practice': ['practice/gateway/catalog-bridge.test.cjs', 'practice/manager.test.cjs',
                 'practice/medusa/imported.test.cjs', 'practice/medusa/site.test.cjs',
                 'practice/medusa/lanes.test.cjs'],
    'offline-engine': ['desktop/offline/engine.test.cjs', 'desktop/offline/ipc.test.cjs'],
    'offline-sync': ['desktop/offline/sync.test.cjs'],
    'offline-crash': ['demo/offline-recovery.test.mjs'],
    'identity': ['demo/shift-auth.test.mjs', 'demo/shift-http.test.mjs'],
    'checkout-documents': ['demo/register-cart.test.mjs', 'demo/register-http.test.mjs',
                           'demo/register-documents.test.mjs', 'demo/shift-ledger.test.mjs',
                           'demo/shift.test.mjs', 'demo/tenders.test.mjs', 'demo/cashier-server.test.mjs',
                           'demo/register-refund.test.mjs', 'demo/register-report.test.mjs'],
    'payment-services': ['server/argento.test.mjs', 'server/awsClaims.test.mjs', 'server/awsHandler.test.mjs',
                         'server/gateway.test.mjs', 'server/hyp.test.mjs', 'server/medusa.test.mjs',
                         'server/providerSecrets.test.mjs', 'server/relay.test.mjs', 'server/rivhit.test.mjs',
                         'server/staging.test.mjs', 'scripts/argento-lab/claims.test.cjs'],
    'desktop-shell': ['desktop/main.test.cjs', 'desktop/policy.test.cjs', 'desktop/server-contract.test.cjs',
                      'desktop/offline/ui.test.cjs'],
}
SCOPES = {
    'practice': 'Local fixture, simulated import, manager, sites and handoff',
    'offline-engine': 'Linux Node, disposable SQLite, synthetic worker grant and IPC doubles',
    'offline-sync': 'Linux Node, simulated transport and local test receiver',
    'offline-crash': 'Linux process SIGKILL at controlled SQLite boundaries',
    'identity': 'Linux HTTP and synthetic cashier/manager credentials',
    'checkout-documents': 'Linux component and HTTP simulation',
    'payment-services': 'Linux Node, provider and Medusa doubles. No provider was contacted',
    'desktop-shell': 'Linux Node, window doubles and simulated DOM',
    'windows-shell': 'Linux Node contracts and mocked Electron windows for the Windows kit',
    'encrypted-storage': 'Linux native SQLCipher binding with synthetic SQLite data',
    'employees': 'Linux HTTP server, shift ledger and offline engine with synthetic workers',
    'offline-acceptance': 'Linux Node, SQLite and SQLCipher, kernel network and disk limits, SIGKILL',
    'self-check': 'Deliberate faults in temporary copies of the product code',
    'unit': 'Jest with doubles',
    'types': 'TypeScript compiler',
    'performance': 'Linux engine process with synthetic inventory, metrics only',
    'performance-encrypted': 'Linux engine process on SQLCipher with synthetic inventory, metrics only',
    'electron': 'Real unpackaged Electron on Linux, loopback-only network namespace',
    'browser-suite': 'Linux Chromium, disposable PostgreSQL and fixture catalog with simulated tender',
    'browser-cold-start': 'New browser window with the network disabled, after an earlier session',
    'browser-journey': 'Linux Chromium and disposable Medusa, one full shift from opening to Z',
    'browser-reload': 'Linux Chromium and disposable Medusa, reload during a partly paid sale',
    'browser-lost-reply': 'Linux Chromium and disposable Medusa, payment reply dropped after commit',
    'browser-catalog': 'Linux Chromium and disposable Medusa, 152 synthetic products, sizes, quantity and stock',
    'browser-tax': 'Linux Chromium and disposable Medusa with 18% synthetic VAT included in prices',
    'browser-handoff': 'Two Linux Chromium windows and disposable Medusa, baskets from kiosk, seller and self-scan',
    'browser-session': 'Linux Chromium and disposable Medusa, login, logout, worker switch, setup and a short server outage',
    'browser-orders': 'Linux Chromium and disposable Medusa, copy, partial refund, order search, promotion and cash difference',
    'browser-performance': 'Linux Chromium and disposable Medusa on the same machine, metrics only',
}
BROWSER_FLOWS = [('flows.py','journey'),('extended.py','orders'),('extended.py','session'),('extended.py','catalog'),
                 ('extended.py','handoff'),('flows.py','lost-reply'),('flows.py','reload'),('extended.py','tax')]
ENVIRONMENTS = {  # one column per kind of proof
    'payment-services': 'linux-node', 'electron': 'linux-electron', 'encrypted-storage': 'linux-sqlcipher',
    'performance-encrypted': 'linux-sqlcipher',
}

def sha256(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream,'sha256').hexdigest()

def git_status(source):
    def read(*args):
        return subprocess.run(['git','-C',str(source),*args],text=True,capture_output=True,check=False).stdout.strip()
    changed=[line[3:] for line in read('status','--porcelain').split('\n') if line]
    return {'commit':read('rev-parse','HEAD') or None,'branch':read('rev-parse','--abbrev-ref','HEAD') or None,
            'working_tree_changes':bool(changed),
            'product_code_changes':[path for path in changed if not path.startswith('verification/')]}

def column(group, environment=''):
    if group.startswith('browser'): return 'linux-chromium'
    if 'SQLCipher' in environment and 'Electron' not in environment: return 'linux-sqlcipher'
    return ENVIRONMENTS.get(group,'linux-node')

def shown(command):
    """The command as someone would type it from the repository root, without local paths."""
    return ' '.join('node' if i==0 and Path(part).name=='node' else str(part).replace(str(SOURCE)+'/','') for i,part in enumerate(command))

def launch(group, command, cwd, out, scratch, timeout=60, default='passed_fixture', env=None):
    log=out/(group+'.log')
    records=out/(group+'.checks.jsonl')
    now=datetime.now(timezone.utc)
    environment={**os.environ,'TMPDIR':str(scratch),'POS_QA_RECORDS':str(records),**(env or {})}
    reason=None
    try:
        with log.open('w') as output:
            process=subprocess.run(command,cwd=cwd,env=environment,stdout=output,
                                   stderr=subprocess.STDOUT,timeout=timeout,check=False)
        result={0:default,BLOCKED_EXIT:'blocked'}.get(process.returncode,'failed')
        rc=process.returncode
    except (OSError,subprocess.TimeoutExpired) as error:
        with log.open('a') as output: output.write(type(error).__name__+'\n')
        result,rc,reason='blocked',None,type(error).__name__
    elapsed=(datetime.now(timezone.utc)-now).total_seconds()
    text=log.read_text(errors='replace')
    if result=='blocked':
        reason=next(iter(re.findall(r'^BLOCKED: (.+)$',text,flags=re.M)),reason)
    entry={'group':group,'scope':SCOPES[group],'environment':column(group),'status':result,'exit_code':rc,
           'duration_seconds':round(elapsed,3),'command':shown(command).replace(str(out),'<run>').replace(str(scratch),'<tmp>'),
           'log':log.name,'sha256':sha256(log)}
    if env: entry['command']=' '.join(f'{k}={v}' for k,v in env.items())+' '+entry['command']
    if reason: entry['reason']=reason
    totals=dict(re.findall(r'^# (tests|pass|fail|skipped) (\d+)\s*$',text,flags=re.M))
    if totals:
        entry['checks']={key:int(value) for key,value in totals.items()}
        if rc==0 and (not int(totals.get('pass',0)) or int(totals.get('fail',0))):
            entry['status']='failed'
    elif '--test' in command and rc==0:
        entry['status']='failed'
    if group=='unit':
        summary=re.search(r'^Tests:.*?(\d+) passed, (\d+) total',text,flags=re.M)
        entry['checks']={'tests':int(summary[2]),'pass':int(summary[1])} if summary else {}
        if rc==0 and not summary: entry['status']='failed'
    if records.exists():
        entry['records']=[json.loads(line) for line in records.read_text().splitlines()]
        entry['records_file'],entry['records_sha256']=records.name,sha256(records)
        found={record['status'] for record in entry['records']}
        if entry['status']=='passed_fixture':
            entry['status']=next((s for s in ('failed','gap_observed','blocked') if s in found),'passed_fixture')
    return entry

def attach_metrics(entry, file):
    """Add measured values and the machine they belong to."""
    if not file.exists(): return
    data=json.loads(file.read_text())
    entry['metrics']={key:data[key] for key in ('p95_ms','samples','scope','catalog','variants','storage','cpu','snapshot_install_ms') if key in data}
    entry['metrics']['file'],entry['metrics']['sha256']=file.name,sha256(file)

def main():
    parser=argparse.ArgumentParser(description=__doc__,formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--source',type=Path,default=SOURCE)
    parser.add_argument('--unit',action='store_true',help='Run Jest and the TypeScript compiler')
    parser.add_argument('--browser',action='store_true',help='Start new fixture-only browser test stacks')
    parser.add_argument('--electron',action='store_true',help='Drive the real Electron register without a network')
    parser.add_argument('--benchmark',action='store_true',help='Measure the 100k catalog, and Electron and browser timings when those are enabled')
    parser.add_argument('--all',action='store_true',help='Everything above')
    args=parser.parse_args()
    if args.all: args.unit=args.browser=args.electron=args.benchmark=True
    node=shutil.which('node')
    if not node:
        sys.exit('Node.js is required.')
    source=args.source.resolve(strict=True)
    start=datetime.now(timezone.utc)
    run=ROOT/'runs'/start.strftime('%Y%m%dT%H%M%S%fZ')
    run.mkdir(mode=0o700,parents=True)
    # Outside the source tree: the TypeScript compiler and Jest would pick up temporary copies of the product.
    scratch=Path(tempfile.mkdtemp(prefix='pos-qa-run-'))
    try:
        return verify(args,node,source,start,run,scratch)
    finally:
        shutil.rmtree(scratch,ignore_errors=True)

def verify(args, node, source, start, run, scratch):
    results=[]

    def record(entry):
        results.append(entry)
        checks=entry.get('checks')
        note=' '+str(checks) if checks else ''
        if entry.get('reason'): note+=' '+entry['reason']
        print(f"{entry['group']}: {entry['status']}{note}",flush=True)
        for item in entry.get('records',[]):
            if item['status']!='passed_fixture': print(f"  {item['id']}: {item['status']} · {item['actual']}",flush=True)
    def skipped(group,status,reason):
        record({'group':group,'scope':SCOPES[group],'environment':column(group),'status':status,'reason':reason})
    tap=[node,'--test','--test-reporter=tap']

    # Independent checks share the machine. Anything that is timed runs alone afterwards.
    parallel=[(name,[node,'--experimental-strip-types','--test','--test-reporter=tap',*files],source,60)
              for name,files in NODE_GROUPS.items()]
    parallel.append(('employees',[*tap,str(ROOT/'tests/employees.test.cjs')],source,60))
    parallel.append(('self-check',[node,str(ROOT/'mutations.cjs')],source,120))
    shell_files = sorted((SHELL/'Tests').glob('*.test.cjs'))
    if len(shell_files)>=3 and all(path.is_file() for path in shell_files):
        parallel.append(('windows-shell',[*tap,*map(str,shell_files)],SHELL,60))
    else:
        skipped('windows-shell','blocked','Isolated HomeTrace source and tests are unavailable')
    storage = subprocess.run([node,'-e',"require('@journeyapps/sqlcipher')"],cwd=source/'desktop',
                             stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=False).returncode==0
    if storage:
        parallel.append(('encrypted-storage',[*tap,'offline/db.test.cjs','offline/db-crash.test.cjs','offline/sync-encrypted.test.cjs'],source/'desktop',60))
    else:
        skipped('encrypted-storage','blocked','The native SQLCipher binding could not be loaded in this runtime')
    if args.unit:
        parallel.append(('unit',[node,'node_modules/jest/bin/jest.js','--forceExit','--maxWorkers=2'],source,400))
        parallel.append(('types',[node,'node_modules/typescript/bin/tsc','--noEmit'],source,300))
    else:
        skipped('unit','not_run','Enable with --unit'); skipped('types','not_run','Enable with --unit')
    with ThreadPoolExecutor(max_workers=max(1,min(3,(os.cpu_count() or 2)-1))) as pool:
        jobs=[pool.submit(launch,name,command,cwd,run,scratch,limit,env={'EXPO_PUBLIC_PAYMENT_PROVIDER':'mock'} if name=='unit' else None)
              for name,command,cwd,limit in parallel]
        for job in jobs: record(job.result())

    record(launch('offline-acceptance',[*tap,str(ROOT/'tests/offline-acceptance.test.cjs')],source,run,scratch,240,env={'POS_QA_SOURCE':str(source)} if source!=SOURCE else None))
    if args.benchmark:
        for group,mode in (('performance','plain'),('performance-encrypted','sqlcipher')):
            if mode=='sqlcipher' and not storage:
                skipped(group,'blocked','The native SQLCipher binding could not be loaded in this runtime'); continue
            (scratch/mode).mkdir()
            entry=launch(group,[node,str(ROOT/'benchmark.cjs'),str(source/'desktop/offline/engine.cjs'),str(scratch/mode),mode],
                         ROOT,run,scratch,timeout=120,default='observed')
            if entry['status']=='observed':
                # The benchmark writes one JSON object. Node may prepend an SQLite warning.
                raw=(run/entry['log']).read_text()
                data=json.loads(raw[raw.index('{'):raw.rindex('}')+1])
                target=run/(group+'.json')
                target.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n')
                attach_metrics(entry,target)
            record(entry)
    if args.electron:
        entry=launch('electron',['bash',str(ROOT/'electron/run.sh'),str(run)],ROOT,run,scratch,timeout=240,
                     env={'POS_QA_SAMPLES':'20'} if args.benchmark else None)
        attach_metrics(entry,run/'electron-start.json')
        record(entry)
    else:
        skipped('electron','not_run','Enable the real Electron register with --electron')
    browser=['bash',str(ROOT/'run-browser.sh'),str(run)]
    if args.browser:
        entry=launch('browser-suite',browser,ROOT,run,scratch,timeout=240)
        record(entry)
        probe=run/'web-offline.json'
        if probe.exists():
            found=json.loads(probe.read_text())
            record({**entry,'group':'browser-cold-start','scope':SCOPES['browser-cold-start'],'status':found['status'],'log':probe.name,'sha256':sha256(probe),
                'records':[{'id':'WEB-00','scenario':found['scenario'],'environment':'Linux Chromium','network':'browser offline mode',
                'expected':'a new register window opens with no network','status':found['status'],
                'actual':found['error'] or 'The catalog was shown'}]})
        else:
            skipped('browser-cold-start','blocked','The browser sale did not finish')
        # Two stacks at a time, each with its own ports. Timings run alone at the end.
        slots=Queue()
        for slot in ('0','1'): slots.put(slot)
        def flow_job(suite,flow):
            slot=slots.get()
            try:
                return launch('browser-'+flow,[*browser,str(ROOT/'web'/suite)],ROOT,run,scratch,timeout=300,env={'POS_QA_FLOW':flow,'POS_QA_SLOT':slot})
            finally: slots.put(slot)
        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs=[pool.submit(flow_job,suite,flow) for suite,flow in BROWSER_FLOWS]
            for job in jobs: record(job.result())
        if args.benchmark:
            entry=launch('browser-performance',[*browser,str(ROOT/'web/flows.py')],ROOT,run,scratch,timeout=300,env={'POS_QA_FLOW':'performance'},default='observed')
            attach_metrics(entry,run/'browser-performance.json')
            record(entry)
    else:
        for group in ('browser-suite',*('browser-'+flow for _,flow in BROWSER_FLOWS)):
            skipped(group,'not_run','Enable the isolated browser stack with --browser')

    system=platform.freedesktop_os_release().get('PRETTY_NAME') if sys.platform=='linux' else platform.platform()
    evidence={
        'schema':2,'mode':'synthetic-only','started_at_utc':start.isoformat(),
        'finished_at_utc':datetime.now(timezone.utc).isoformat(),'source':git_status(source),
        'runtime':{'node':subprocess.check_output([node,'--version'],text=True).strip(),'python':platform.python_version(),
                   'platform':sys.platform,'os':system,'architecture':platform.machine()},
        'command':'python3 verification/verify.py '+' '.join(sys.argv[1:]),
        'scenario_matrix_sha256':sha256(ROOT/'scenarios.json'),
        'results':results,
        'checks':coverage_map.checks(results,column),
        'scenario_status':coverage_map.matrix(results,column),
        'artifacts':[{'path':file.name,'sha256':sha256(file)} for file in sorted(run.glob('*.png'))],
        'release_status':'not_assessed',
    }
    report=run/'evidence.json'
    report.write_text(json.dumps(evidence,ensure_ascii=False,indent=2)+'\n')
    (run/'summary.md').write_text(coverage_map.summary(evidence))
    print(report,flush=True)
    print(run/'summary.md',flush=True)
    return int(any(entry['status'] in ('failed','gap_observed','blocked') for entry in results))

if __name__=='__main__':
    sys.exit(main())
