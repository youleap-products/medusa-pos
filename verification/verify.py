#!/usr/bin/env python3
"""Capture evidence from the isolated synthetic POS baseline."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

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
                           'demo/shift.test.mjs', 'demo/tenders.test.mjs'],
}
SCOPES = {
    'practice': 'Local fixture, simulated import, manager, sites and handoff',
    'offline-engine': 'Linux Node, disposable SQLite, synthetic worker grant and IPC doubles',
    'offline-sync': 'Linux Node, simulated transport and local test receiver',
    'offline-crash': 'Linux process SIGKILL at controlled SQLite boundaries',
    'identity': 'Linux HTTP and synthetic cashier/manager credentials',
    'checkout-documents': 'Linux component and HTTP simulation',
    'windows-shell': 'Linux Node contracts and mocked Electron windows for the Windows kit',
    'encrypted-storage': 'Linux native SQLCipher binding with synthetic SQLite data',
    'performance': 'Linux engine process with synthetic inventory, metrics only',
    'browser-suite': 'Linux Chromium, disposable PostgreSQL and fixture catalog with simulated tender',
}

def sha256(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream,'sha256').hexdigest()

def git_status(source):
    def read(*args):
        return subprocess.run(['git','-C',str(source),*args],text=True,capture_output=True,check=False).stdout.strip()
    return {'commit':read('rev-parse','HEAD') or None,
            'working_tree_changes':bool(read('status','--porcelain','--untracked-files=no'))}

def launch(group, command, cwd, out, timeout=60, default='passed_fixture'):
    log=out/(group+'.log')
    now=datetime.now(timezone.utc)
    environment=os.environ.copy()
    environment['TMPDIR']=str(out/'tmp')
    try:
        with log.open('w') as output:
            process=subprocess.run(command,cwd=cwd,env=environment,stdout=output,
                                   stderr=subprocess.STDOUT,timeout=timeout,check=False)
        result={0:default,BLOCKED_EXIT:'blocked'}.get(process.returncode,'failed')
        rc=process.returncode
    except (OSError,subprocess.TimeoutExpired) as error:
        with log.open('a') as output: output.write(type(error).__name__+'\n')
        result='blocked'
        rc=None
    elapsed=(datetime.now(timezone.utc)-now).total_seconds()
    entry={'group':group,'scope':SCOPES[group],'status':result,'exit_code':rc,
           'duration_seconds':round(elapsed,3),'log':log.name,'sha256':sha256(log)}
    totals=dict(re.findall(r'^# (tests|pass|fail|skipped) (\d+)\s*$',log.read_text(errors='replace'),flags=re.M))
    if totals:
        entry['checks']={key:int(value) for key,value in totals.items()}
        if rc==0 and (not int(totals.get('pass',0)) or int(totals.get('fail',0))):
            entry['status']='failed'
    elif command[0]=='node' and '--test' in command and rc==0:
        entry['status']='failed'
    return entry

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source',type=Path,default=SOURCE)
    parser.add_argument('--browser',action='store_true',help='Start a new fixture-only browser test stack')
    parser.add_argument('--benchmark',action='store_true',help='Measure the 100k catalog on this machine')
    args=parser.parse_args()
    node=shutil.which('node')
    if not node:
        sys.exit('Node.js is required.')
    source=args.source.resolve(strict=True)
    start=datetime.now(timezone.utc)
    run=ROOT/'runs'/start.strftime('%Y%m%dT%H%M%S%fZ')
    run.mkdir(mode=0o700,parents=True)
    (run/'tmp').mkdir(mode=0o700)
    results=[]

    def record(entry):
        results.append(entry)
        checks=entry.get('checks')
        note=' '+str(checks) if checks else ''
        print(f"{entry['group']}: {entry['status']}{note}",flush=True)

    for name,files in NODE_GROUPS.items():
        record(launch(name,[node,'--experimental-strip-types','--test','--test-reporter=tap',*files],source,run))
    shell_files = sorted((SHELL/'Tests').glob('*.test.cjs'))
    if len(shell_files)>=3 and all(path.is_file() for path in shell_files):
        record(launch('windows-shell',[node,'--test','--test-reporter=tap',*map(str,shell_files)],SHELL,run))
    else:
        record({'group':'windows-shell','scope':SCOPES['windows-shell'],'status':'blocked',
                'reason':'Isolated HomeTrace source and tests are unavailable'})
    storage = subprocess.run([node,'-e',"require('@journeyapps/sqlcipher')"],cwd=source/'desktop',
                             stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=False)
    if storage.returncode==0:
        files=['offline/db.test.cjs','offline/db-crash.test.cjs','offline/sync-encrypted.test.cjs']
        record(launch('encrypted-storage',[node,'--test','--test-reporter=tap',*files],source/'desktop',run))
    else:
        record({'group':'encrypted-storage','scope':SCOPES['encrypted-storage'],'status':'blocked',
                'reason':'The native SQLCipher binding could not be loaded in this runtime'})
    if args.benchmark:
        engine=source/'desktop/offline/engine.cjs'
        entry=launch('performance',[node,str(ROOT/'benchmark.cjs'),str(engine),str(run/'tmp')],
                     ROOT,run,timeout=120,default='observed')
        if entry['status']=='observed':
            # The benchmark writes one JSON object. Node may prepend an SQLite warning.
            raw=(run/entry['log']).read_text()
            data=json.loads(raw[raw.index('{'):raw.rindex('}')+1])
            (run/'benchmark.json').write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n')
            entry['p95_ms']=data['p95_ms']
            entry['samples']=data['samples']
        record(entry)
    if args.browser:
        entry=launch('browser-suite',['bash',str(ROOT/'run-browser.sh'),str(run)],ROOT,run,timeout=240)
        probe=run/'web-offline.json'
        if probe.exists():
            entry['cold_start_probe']=json.loads(probe.read_text())
            if entry['status']=='passed_fixture' and entry['cold_start_probe']['status']!='passed_fixture':
                entry['status']='gap_observed'
        record(entry)
    else:
        record({'group':'browser-suite','scope':SCOPES['browser-suite'],'status':'not_run',
                'reason':'Enable the isolated browser stack with --browser'})
    evidence={
        'schema':1,'mode':'synthetic-only','started_at_utc':start.isoformat(),
        'finished_at_utc':datetime.now(timezone.utc).isoformat(),'source':git_status(source),
        'runtime':{'node':subprocess.check_output([node,'--version'],text=True).strip(),
                   'platform':sys.platform, 'architecture':os.uname().machine if hasattr(os,'uname') else os.environ.get('PROCESSOR_ARCHITECTURE')},
        'scenario_matrix_sha256':sha256(ROOT/'scenarios.json'),
        'results':results,
        'release_status':'not_assessed',
    }
    report=run/'evidence.json'
    report.write_text(json.dumps(evidence,ensure_ascii=False,indent=2)+'\n')
    print(report,flush=True)
    return int(any(entry['status'] in ('failed','gap_observed','blocked') for entry in results))

if __name__=='__main__':
    sys.exit(main())
