#!/usr/bin/env python3
"""Join the feature map with a run's evidence.

  python3 verification/coverage_map.py <run>/evidence.json   validate the map and write COVERAGE-HE.md
"""
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent
ORDER = ['failed','gap_observed','blocked','observed','passed_fixture','not_run']  # the most severe wins
LINUX = {'linux-node':'Linux · Node','linux-sqlcipher':'Linux · SQLCipher','linux-electron':'Linux · Electron','linux-chromium':'Linux · Chromium'}

def load(name): return json.loads((ROOT/name).read_text())
def worst(statuses): return min(statuses,key=ORDER.index,default='not_run')

def checks(results, column):
    """One flat record per check: what ran, where, what was expected and observed, the evidence and the next step."""
    actions,found=load('coverage.json')['next_actions'],[]
    for entry in results:
        evidence=[{'path':entry[file],'sha256':entry[digest]} for file,digest in (('records_file','records_sha256'),('log','sha256')) if entry.get(file)]
        for item in entry.get('records',[]):
            passed=item['status']=='passed_fixture'
            found.append({**{key:item[key] for key in ('id','scenario','network','expected','actual','status')},'data':'synthetic',
                          'environment':column(entry['group'],item['environment']),'environment_detail':item['environment'],
                          'group':entry['group'],'command':entry['command'],'duration_ms':item.get('duration_ms'),'evidence':evidence,
                          'next_action':None if passed else actions.get(item['id'],'Inspect the log and assign an owner')})
    return found

def matrix(results, column):
    """Status of every scenario in every environment. Environments that were not available stay visible as not_run."""
    coverage,rows=load('coverage.json'),[]
    flat=checks(results,column)
    for scenario in load('scenarios.json')['scenarios']:
        seen={}
        for item in flat:
            if item['scenario']==scenario['id']: seen.setdefault(item['environment'],[]).append((item['status'],item['id']))
        for entry in results:
            if entry['group'] in scenario['baseline_groups'] and not entry.get('records'):
                seen.setdefault(entry['environment'],[]).append((entry['status'],entry['group']))
        environments={name:{'status':worst([s for s,_ in values]),'evidence':[i for _,i in values]} for name,values in seen.items()}
        for target in coverage['gate_targets'][scenario['required_gate']]+coverage['extra_targets'].get(scenario['id'],[]):
            environments[target]={'status':'not_run','condition':coverage['targets'][target]['condition']}
        rows.append({'scenario':scenario['id'],'area':scenario['area'],'required_gate':scenario['required_gate'],
                     'gate_status':'open','environments':environments})
    return rows

def metrics_rows(evidence):
    for entry in evidence['results']:
        for name,value in entry.get('metrics',{}).get('p95_ms',{}).items():
            samples=entry['metrics']['samples']
            count=samples.get(name) or next((n for key,n in samples.items() if name.startswith(key)),None)
            yield entry['group'],name,value,count

def summary(evidence):
    source,runtime=evidence['source'],evidence['runtime']
    lines=['# POS verification run','',f"- Commit: `{source['commit']}` on `{source['branch']}`, product code changed locally: {source['product_code_changes'] or 'no'}",
           f"- Machine: {runtime['os']}, {runtime['architecture']}, Node {runtime['node']}",f"- Command: `{evidence['command']}`",
           f"- Time: {evidence['started_at_utc']} to {evidence['finished_at_utc']}",'- Data: synthetic only. This is not a release approval.','',
           '| Group | Status | Checks | Seconds | Log SHA-256 |','|---|---|---|---|---|']
    for e in evidence['results']:
        counts=e.get('checks') or {}
        total=f"{counts['pass']}/{counts['tests']}" if counts.get('tests') else str(len(e.get('records',[])) or '')
        lines.append(f"| {e['group']} | {e['status']} | {total} | {e.get('duration_seconds','')} | `{e.get('sha256','')[:12]}` |")
    lines+=['','| Check | Scenario | Environment | Status | Expected | Observed | Next |','|---|---|---|---|---|---|---|']
    lines+=[f"| {c['id']} | {c['scenario']} | {c['environment']} | {c['status']} | {c['expected']} | {c['actual'].replace('|','/')} | {c['next_action'] or ''} |" for c in evidence['checks']]
    rows=list(metrics_rows(evidence))
    if rows: lines+=['','| Measurement | p95 ms | Samples |','|---|---|---|']+[f'| {g} · {n} | {v} | {c} |' for g,n,v,c in rows]
    return '\n'.join(lines)+'\n'

def feature_status(feature, by_check, by_group):
    """Direct checks decide. A feature with component evidence only says so."""
    direct=[by_check[c] for c in feature['checks'] if c in by_check]
    if direct: return worst(direct),'מסלול'
    parts=[by_group[g] for g in feature['groups']+(['unit'] if feature['tests'] else []) if by_group.get(g,'not_run')!='not_run']
    return (worst(parts),'רכיב') if parts else ('not_run','אין')

def validate(coverage, known_checks, known_groups):
    scenarios={s['id'] for s in load('scenarios.json')['scenarios']}
    problems,ids=[],[f['id'] for f in coverage['features']]
    problems+=[f'duplicate feature {i}' for i in set(ids) if ids.count(i)>1]
    used={s for f in coverage['features'] for s in f['scenarios']}
    problems+=[f'scenario {s} has no feature' for s in sorted(scenarios-used)]
    for f in coverage['features']:
        problems+=[f"{f['id']}: unknown scenario {s}" for s in f['scenarios'] if s not in scenarios]
        problems+=[f"{f['id']}: missing file {p}" for p in f['tests']+[p for p in f['surface'] if p!='—'] if not (ROOT.parent/p).exists()]
        problems+=[f"{f['id']}: unknown check {c}" for c in f['checks'] if c not in known_checks]
        problems+=[f"{f['id']}: unknown group {g}" for g in f['groups'] if g not in known_groups]
        if not f['next'] and f['missing']: problems.append(f"{f['id']}: no condition to continue")
    return problems

def render(evidence, coverage):
    by_check={c['id']:c['status'] for c in evidence['checks']}
    by_group={e['group']:e['status'] for e in evidence['results']}
    source,runtime=evidence['source'],evidence['runtime']
    states=[(f,*feature_status(f,by_check,by_group)) for f in coverage['features']]
    count=lambda status,level=None: sum(s==status and level in (None,l) for _,s,l in states)
    lines=['# Youleap POS · מפת כיסוי','',
        'הקובץ נוצר מ־[coverage.json](coverage.json) ומראיות הריצה. לעדכון: `python3 verification/coverage_map.py <run>/evidence.json`.','',
        f"קוד שנבדק: `{source['commit']}` · {runtime['os']}, ‏{runtime['architecture']}, ‏Node {runtime['node']} · {evidence['started_at_utc'][:16].replace('T',' ')} UTC · נתונים סינתטיים בלבד.",'',
        f"{len(states)} יכולות: {count('passed_fixture','מסלול')} עברו במסלול ישיר, {count('passed_fixture','רכיב')+count('observed')} נבדקו ברמת רכיב או מדידה בלבד, {count('gap_observed')} עם פער מוכח, {count('failed')} נכשלו, {count('blocked')} חסומות, {count('not_run')} לא נבדקו.",'',
        '**רמת הוכחה.** מסלול: בדיקה שמפעילה את היכולת עצמה דרך מסך, שרת או מנוע. רכיב: בדיקות של חלקי קוד בלבד, ואין בהן הוכחה שהמסלול עובד לקופאי. אף שורה אינה אישור ל־Windows, ל־Android, לציוד או לספק.','']
    area=None
    for f,status,level in states:
        if f['area']!=area:
            area=f['area']
            lines+=['',f'## {area}','','| מזהה | יכולת ומסלול | צפוי | מצב | רמה | ראיות | חסר | תנאי להמשך |','|---|---|---|---|---|---|---|---|']
        proof=', '.join([f'`{c}`' for c in f['checks']]+f['groups']+[f'[{Path(t).name}](../{t})' for t in f['tests']]) or '—'
        lines.append(f"| {f['id']} | **{f['name']}**<br>{f['user_path']}<br>תנאי: {f['preconditions']}<br>דרישה: {', '.join(f['requirements']+f['scenarios'])}<br>קוד: {', '.join('`'+s+'`' for s in f['surface'])} | {f['expected']} | {status} | {level} | {proof} | {f['missing'] or '—'} | {f['next'] or '—'} |")
    lines+=['','## תרחיש × סביבה','','`open` בעמודת השער: ראיות דמה אינן סוגרות אותו.','','| תרחיש | סביבות שנבדקו | סביבות שלא נבדקו | שער נדרש |','|---|---|---|---|']
    for row in evidence['scenario_status']:
        ran=[f"{LINUX[n]}: {e['status']}" for n,e in row['environments'].items() if n in LINUX]
        rest=[f"{coverage['targets'][n]['name']}: not_run" for n in row['environments'] if n not in LINUX]
        lines.append(f"| {row['scenario']} · {row['area']} | {'<br>'.join(ran) or 'not_run'} | {'<br>'.join(rest)} | {row['required_gate']} · open |")
    lines+=['','תנאי להמשך לכל סביבה:','']+[f"- **{t['name']}:** {t['condition']}." for t in coverage['targets'].values()]
    return '\n'.join(lines)+'\n'

if __name__=='__main__':
    if len(sys.argv)!=2: sys.exit(__doc__)
    evidence,coverage=json.loads(Path(sys.argv[1]).read_text()),load('coverage.json')
    problems=validate(coverage,{c['id'] for c in evidence['checks']},{e['group'] for e in evidence['results']}|{'performance','performance-encrypted','browser-performance','browser-cold-start'})
    if problems: sys.exit('\n'.join(problems))
    (ROOT/'COVERAGE-HE.md').write_text(render(evidence,coverage))
    print(ROOT/'COVERAGE-HE.md')
