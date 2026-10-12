#!/usr/bin/python3
"""Run the isolated Boby fixture environment under Seatbelt. No host secrets copied."""
import os, sys, json, pathlib, subprocess, time
ROOT = pathlib.Path(__file__).resolve().parents[2]
TASK = ROOT.parents[1]
OUT = TASK / 'outputs/implementation-2026-10-11' / os.environ.get('BOBY_PROOF_RUN','foundation')
DATA = OUT / 'runtime'
NODE = '/opt/homebrew/bin/node'
DATA.mkdir(parents=True, exist_ok=True)
(ROOT/'tests/local-lab/active-proof-root.txt').write_text(str(OUT))
env = {'PATH': '/opt/homebrew/bin:/usr/bin:/bin', 'NODE_ENV': 'test', 'BOBY_PROOF_ROOT':str(OUT), 'OTEL_SERVICE_NAME':'boby-local-foundation',
       'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null',
       'HOME': os.environ['HOME'], 'COUNCIL_PORT': '31171', 'COUNCIL_COOKIE_SECURE': 'false',
       'BOBY_MEMORY_V2_BOOT_INDEX': '0', 'BOBY_EVAL_MODE': '0',
       'BOBY_DATA_ROOT': str(DATA), 'BOBY_DB_PATH': str(DATA/'fixture.sqlite'),
       'BOBY_KEYCHAIN_FILE': str(DATA/'fixture-keychain.json'),
       'BOBY_EDITOR_ROOT': str(DATA/'editor'), 'BOBY_LOG_DIR': str(DATA/'logs'),
       'BOBY_AUDIT_JSONL_PATH': str(DATA/'audit.jsonl'), 'BOBY_WORKFLOWS_DIR': str(DATA/'workflows'),
       'BOBY_MEDIA_DIR': str(DATA/'media'), 'BOBY_PROJECTS_ROOT': str(DATA/'projects'),
       'BOBY_WEB_DIST_DIR': str(DATA/'web-dist'), 'BOBY_MEMORY_V2_ROOT': str(DATA/'memory-root'),
       'CLAUDE_CLI': str(ROOT/'tests/local-lab/fake-claude.mjs'), 'CLAUDE_CLI_MODEL': 'autopsy-local-v1'}
env.update({'CODEX_CLI':'/usr/bin/false','GEMINI_CLI':'/usr/bin/false','KIMI_CLI':'/usr/bin/false'})
if 'CODEX_HOME' in os.environ: env['CODEX_HOME'] = os.environ['CODEX_HOME']
for key in ['BOBY_DATA_ROOT','BOBY_EDITOR_ROOT','BOBY_LOG_DIR','BOBY_WORKFLOWS_DIR','BOBY_MEDIA_DIR',
            'BOBY_PROJECTS_ROOT','BOBY_WEB_DIST_DIR','BOBY_MEMORY_V2_ROOT']:
    pathlib.Path(env[key]).mkdir(parents=True, exist_ok=True)
keychain = pathlib.Path(env['BOBY_KEYCHAIN_FILE'])
if not keychain.exists():
    keychain.write_text(json.dumps({'council-chat:auth-token': 'local-autopsy-fixture-token-2026-10-11',
                                  'council-chat:auth-token-created-at': '2026-10-11T00:00:00.000Z'}))
    keychain.chmod(0o600)
(OUT/'fixture-env.json').write_text(json.dumps(env, indent=2))
profile = '(version 1)\n(allow default)\n(deny network*)\n'
profile += '(allow network-outbound (remote ip "localhost:*"))\n'
profile += '(allow network-inbound (local ip "localhost:*"))\n'
profile += '(deny file-write*)\n'
for path in [str(ROOT),str(OUT),'/private/tmp','/private/var/folders','/dev/null']:
    profile += '(allow file-write* (subpath '+json.dumps(path)+'))\n'
for path in ['/Users/sami/.codex','/Users/sami/.claude','/Users/sami/.config',
             '/Users/sami/.ssh','/Users/sami/.aws','/Users/sami/.gemini','/Users/sami/Library/Keychains']:
    profile += '(deny file-read* (subpath '+json.dumps(path)+'))\n'
sb = OUT/'isolation.sb'; sb.write_text(profile)
args = sys.argv[1:]
if '--test' in args:
    env['BOBY_DB_PATH'] = str(DATA/('suite-'+pathlib.Path(args[-1]).name+'.sqlite'))
    args.insert(1,'--test-force-exit')
    args.insert(1,'--test-timeout=120000')
command = ['/usr/bin/sandbox-exec','-f',str(sb),NODE,*args]
log = OUT/('run-'+str(time.time_ns())+'.log')
(OUT/'commands.jsonl').open('a').write(json.dumps({'command':command,'cwd':str(ROOT),'log':str(log),'db':env['BOBY_DB_PATH']})+'\n')
proc=subprocess.Popen(['/usr/bin/sandbox-exec','-f',str(sb),NODE,*args],cwd=ROOT,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
with log.open('wb') as out:
    for chunk in iter(lambda: proc.stdout.readline(),b''):
        out.write(chunk);out.flush();sys.stdout.buffer.write(chunk);sys.stdout.buffer.flush()
raise SystemExit(proc.wait())
