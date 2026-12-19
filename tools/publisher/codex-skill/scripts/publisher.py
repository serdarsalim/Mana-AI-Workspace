#!/usr/bin/env python3
"""Publisher editorial bridge. Uses the cockpit HTTP writer over the owner's SSH.
No publish, approval, generation, deletion, or direct SQLite write commands.
"""
import argparse
import base64
import datetime as dt
import json
import mimetypes
from pathlib import Path
import shlex
import subprocess
import sys

REMOTE = '''import json,sys,urllib.request,urllib.error
x=json.load(sys.stdin)
data=json.dumps(x['body']).encode() if x.get('body') is not None else None
r=urllib.request.Request('http://127.0.0.1:7317'+x['path'], data=data, method=x['method'], headers={'Content-Type':'application/json'})
try:
 with urllib.request.urlopen(r,timeout=40) as f: print(f.read().decode())
except urllib.error.HTTPError as e:
 print(e.read().decode(),file=sys.stderr); sys.exit(1)
'''
START = '<!-- publisher-learning:start -->'
END = '<!-- publisher-learning:end -->'
FIELDS = {'body', 'pillar', 'source_url', 'source_note', 'research', 'hooks', 'image_prompt', 'image_url'}
METRICS = {'impressions', 'reactions', 'comments', 'leads'}


def ssh_host():
    """The server's SSH host: MANA_SSH_HOST, else that line in ~/.mana/env."""
    import os
    host = os.environ.get('MANA_SSH_HOST', '').strip()
    if not host:
        env = Path.home() / '.mana' / 'env'
        if env.exists():
            for line in env.read_text().splitlines():
                key, _, value = line.partition('=')
                if key.strip() == 'MANA_SSH_HOST':
                    host = value.strip().strip('"\'')
    if not host:
        raise RuntimeError('Set MANA_SSH_HOST (or MANA_SSH_HOST=... in ~/.mana/env) to the server\'s SSH host.')
    return host


def api(method, path, body=None):
    proc = subprocess.run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
                           ssh_host(), 'python3 -c ' + shlex.quote(REMOTE)],
                          input=json.dumps({'method': method, 'path': path, 'body': body}),
                          text=True, capture_output=True, timeout=55)
    if proc.returncode:
        raise RuntimeError(proc.stderr.strip() or 'Publisher unavailable. Re-read state before retrying a write.')
    return json.loads(proc.stdout)


def state():
    return api('GET', '/api/publisher')


def draft(draft_id):
    return next(d for d in state()['drafts'] if d['id'] == draft_id)


def trail(row):
    return json.loads(row.get('research') or '{}')


def patch(draft_id, data):
    api('PATCH', f'/api/publisher/drafts/{draft_id}', data)
    found = draft(draft_id)
    for k, v in data.items():
        if k == 'action':
            continue
        actual = json.loads(found[k]) if k in ('research', 'hooks') and found.get(k) else found.get(k)
        if actual != v:
            raise RuntimeError(f'Read-back mismatch: {k}. Inspect record before retrying.')
    return found


def load(filename):
    return json.loads(Path(filename).read_text())


def save(filename):
    packet = load(filename)
    if not isinstance(packet.get('body'), str) or not packet['body'].strip():
        raise ValueError('A nonempty finished draft body is required. This bridge never invokes generation.')
    packet['body'] = packet['body'].strip()
    research = packet.get('research')
    if not isinstance(research, dict) or not research.get('record_key'):
        raise ValueError('research.record_key is required; retain it on retries and revisions.')
    if packet.get('pillar') not in ('teach', 'proof', 'take', 'story'):
        raise ValueError('pillar must be teach, proof, take, or story')
    current = state()
    vertical = packet['verticalId']
    if not any(v['id'] == vertical for v in current['verticals']):
        raise ValueError('Unknown verticalId')
    matches = [d for d in current['drafts'] if d['vertical_id'] == vertical
               and trail(d).get('record_key') == research['record_key']]
    if len(matches) > 1:
        raise ValueError('Duplicate record keys; inspect before updating')
    data = {k: v for k, v in packet.items() if k in FIELDS}
    if matches:
        row = matches[0]
        if row['status'] != 'draft':
            raise ValueError('Published/approved copy is historical. Create a new record key for adaptations.')
        # Preserve previous research, observations and revision history.
        old = trail(row)
        merged = {**old, **research}
        for k in ('observations', 'revisions'):
            merged[k] = old.get(k, [])
        if row['body'] != data['body']:
            merged.setdefault('revisions', []).append({'at': dt.datetime.now(dt.timezone.utc).isoformat(), 'body': row['body']})
        data['research'] = merged
        return patch(row['id'], data)
    created = api('POST', '/api/publisher/draft', {**data, 'verticalId': vertical})
    # Create supports editorial metadata; patch also attaches image_url and verifies it all.
    return patch(created['id'], data)


def metrics(draft_id, filename):
    observation = load(filename)
    for key in ('observation_key', 'observed_at', 'window_hours', 'evidence'):
        if key not in observation:
            raise ValueError(f'{key} is required')
    values = observation.get('metrics', {})
    if not isinstance(values, dict) or set(values) - METRICS:
        raise ValueError('Supported metrics: impressions, reactions, comments, leads')
    if any(v is not None and (type(v) is not int or v < 0) for v in values.values()):
        raise ValueError('Metrics must be nonnegative integers or null (unknown)')
    row = draft(draft_id)
    research = trail(row)
    observations = research.setdefault('observations', [])
    previous = next((o for o in observations if o.get('observation_key') == observation['observation_key']), None)
    if previous:
        if previous != observation:
            raise ValueError('Observation key exists with different data; use a new key for a correction')
        return row
    observations.append(observation)
    research.setdefault('items', []).append({
        'title': 'Result: ' + observation['observed_at'], 'url': row.get('post_url'),
        'note': json.dumps(observation, ensure_ascii=False)})
    return patch(draft_id, {**values, 'research': research})


def learning(vertical_id, filename):
    content = Path(filename).read_text().strip()
    if START in content or END in content:
        raise ValueError('Learning text must not include delimiter markers')
    vertical = next(v for v in state()['verticals'] if v['id'] == vertical_id)
    extra = vertical.get('extra') or ''
    if (START in extra) != (END in extra):
        raise ValueError('Incomplete learning block; inspect before updating')
    block = START + '\n' + content + '\n' + END
    if START in extra:
        before, rest = extra.split(START, 1)
        _, after = rest.split(END, 1)
        updated = before + block + after
    else:
        updated = extra + ('\n\n' if extra else '') + block
    api('PUT', f'/api/publisher/verticals/{vertical_id}', {'extra': updated})
    check = next(v for v in state()['verticals'] if v['id'] == vertical_id)
    if check['extra'] != updated:
        raise RuntimeError('Learning read-back mismatch')
    return {'verticalId': vertical_id, 'learning': content}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('list')
    s = commands.add_parser('save'); s.add_argument('file')
    m = commands.add_parser('metrics'); m.add_argument('id', type=int); m.add_argument('file')
    l = commands.add_parser('learn'); l.add_argument('vertical', type=int); l.add_argument('file')
    p = commands.add_parser('posted'); p.add_argument('id', type=int); p.add_argument('url')
    i = commands.add_parser('image'); i.add_argument('id', type=int); i.add_argument('file')
    args = parser.parse_args()
    if args.command == 'list':
        result = state()
    elif args.command == 'save':
        result = save(args.file)
    elif args.command == 'metrics':
        result = metrics(args.id, args.file)
    elif args.command == 'learn':
        result = learning(args.vertical, args.file)
    elif args.command == 'posted':
        if not args.url.startswith('https://'):
            raise ValueError('Supply the actual HTTPS published-post URL')
        row = draft(args.id)
        patch(args.id, {'post_url': args.url})
        if row['status'] != 'posted':
            api('PATCH', f'/api/publisher/drafts/{args.id}', {'action': 'mark-posted'})
        result = draft(args.id)
        if result['status'] != 'posted':
            raise RuntimeError('Posted status not saved')
    else:
        row = draft(args.id)
        if row['status'] != 'draft':
            raise ValueError('Do not replace historical published/approved assets')
        file = Path(args.file)
        mime = mimetypes.guess_type(file.name)[0] or ''
        if mime not in ('image/png', 'image/jpeg', 'image/webp', 'image/gif'):
            raise ValueError('Use PNG, JPEG, WebP, or GIF')
        data = base64.b64encode(file.read_bytes()).decode()
        uploaded = api('POST', '/api/upload', {'dataUrl': f'data:{mime};base64,{data}', 'name': file.name, 'ephemeral': False})
        result = patch(args.id, {'image_url': uploaded['url']})
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, StopIteration, RuntimeError, subprocess.TimeoutExpired) as exc:
        sys.exit(str(exc) or 'Record not found. Read Publisher before retrying.')
