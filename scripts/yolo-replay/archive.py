"""Read archived, observed own-PR work only; each archive is a separate observation.

Join chosen projects, the folded item journal and the last survey inside the same
ZIP, never later snapshots or merge outcomes. A candidate is an item in state
'pr' with an exact URL/branch match to a surveyed open own pull request. Unmatched
items/pulls are outside this denominator. The survey is a cached observation,
not a fresh host read, and archives need not coincide with a decision/pass.
Missing CI/head data remain unknown, not passes. The holds are only a subset of
the archived policy's gates, not a complete eligibility judgment. No host calls,
raw titles, URLs, evidence text, or payloads are emitted.
"""
import argparse
from datetime import datetime
import json
from pathlib import Path
import re
from zipfile import ZipFile

PREFIX = '.hobkin/work/'
BACKUP = re.compile(r'hobkin-backup-(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)\.zip')
ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]*')
HEAD = re.compile(r'[0-9a-f]{40}')
CRITERIA = ('coverage', 'proof', 'safety', 'visibility', 'rollback')


def obj(value):
    return value if isinstance(value, dict) else {}


def read_json(zip, name):
    try:
        return obj(json.loads(zip.read(PREFIX + name)))
    except KeyError:
        return None


def before_cutoff(stamp, cutoff):
    if stamp is not None and datetime.fromisoformat(stamp.replace('Z', '+00:00')) > cutoff:
        raise ValueError('source timestamp after archive cutoff')


def journal(zip, name, key, cutoff):
    try:
        lines = zip.read(PREFIX + name).splitlines()
    except KeyError:
        return {}
    folded = {}
    for line in lines:
        if not line.strip():
            continue
        event = obj(json.loads(line))
        before_cutoff(event.get('updatedAt') or event.get('at'), cutoff)
        identity = event.get(key)
        if isinstance(identity, str) and ID.fullmatch(identity):
            folded.setdefault(identity, {}).update(event)
    return folded


def switch(mode, slug, items):
    # yoloOnProject: legacy homes inherit through the readiness item; settled
    # homes require an explicit true for every project.
    yolo = obj(mode.get('yolo'))
    projects = mode.get('yoloProjects')
    if isinstance(projects, dict):
        return projects.get(slug) is True
    return yolo.get('on') is not True or any(item.get('key') == 'yolo:ready' for item in items.values())


def merge_pulls(mode, slug):
    # rulesOf: false by default, valid booleans only, project overrides global.
    enabled = False
    for rules in (obj(obj(mode.get('yolo')).get('rules')), obj(obj(mode.get('yoloProjectRules')).get(slug))):
        if isinstance(rules.get('mergePulls'), bool):
            enabled = rules['mergePulls']
    return enabled


def has_rating(item):
    review = obj(item.get('review'))
    scores = obj(review.get('scores'))
    return review.get('by') == 'change-review' and all(
        type(obj(scores.get(criterion)).get('score')) is int and 1 <= scores[criterion]['score'] <= 10
        for criterion in CRITERIA
    ) and bool(HEAD.fullmatch(str(review.get('head', ''))))


def holds_of(mode, slug, project, items, item, unit):
    holds = []
    if mode is not None:
        if obj(mode.get('yolo')).get('on') is not True:
            holds.append('global-off')
        if not switch(mode, slug, items):
            holds.append('project-off')
        if not merge_pulls(mode, slug):
            holds.append('merge-pulls-off')
    if project.get('paused'):
        holds.append('project-paused')
    if not has_rating(item):
        holds.append('missing-rating')
    elif unit.get('sha') and item['review']['head'] != unit['sha'] and item['review']['head'] not in (unit.get('sameCode') or []):
        holds.append('rating-head-mismatch')
    if unit.get('headHere') is False:
        holds.append('head-not-here')
    if unit.get('draft') is True:
        holds.append('draft')
    if unit.get('conflict') is True:
        holds.append('conflict')
    if unit.get('review') in ('CHANGES_REQUESTED', 'REVIEW_REQUIRED'):
        holds.append('review-hold')
    if unit.get('ci') == 'none':
        holds.append('no-ci')
    elif unit.get('ci') not in (None, 'passing'):
        holds.append('ci-not-passing')
    return holds


def observations(path):
    match = BACKUP.fullmatch(Path(path).name)
    if not match:
        raise ValueError('expected a daily backup ZIP name')
    day, hour, minute, second = match.groups()
    at = f'{day}T{hour}:{minute}:{second}Z'
    # Backup names are UTC (host/src/backup.ts, backupName).
    cutoff = datetime.fromisoformat(at.replace('Z', '+00:00'))
    with ZipFile(path) as zip:
        mode = read_json(zip, 'mode.json')
        recorded = obj(read_json(zip, 'unmerged.json'))
        before_cutoff(recorded.get('at'), cutoff)
        survey = obj(recorded.get('projects'))
        projects = journal(zip, 'projects.jsonl', 'slug', cutoff)
        for slug, project in sorted(projects.items()):
            if project.get('state') != 'chosen':
                continue
            items = journal(zip, f'{slug}/items.jsonl', 'id', cutoff)
            units = obj(survey.get(slug)).get('open', [])
            for identity, item in sorted(items.items()):
                branch = item.get('branch')
                if item.get('state') != 'pr' or not isinstance(branch, str) or not branch.startswith('hobkin/') or not item.get('pr'):
                    continue
                matches = [unit for unit in units if unit.get('kind') == 'pr' and unit.get('branch') == branch and unit.get('url') == item['pr']]
                if len(matches) != 1:
                    continue
                before_cutoff(obj(item.get('review')).get('at'), cutoff)
                unit = matches[0]
                head = unit.get('sha')
                yield {'at': at, 'project': slug, 'item': identity,
                       'head': head if isinstance(head, str) and HEAD.fullmatch(head) else None,
                       'holds': holds_of(mode, slug, project, items, item, unit)}


UNLISTED_OFF = "hobkin cannot list this branch's required checks, and merging on GitHub's own state alone is turned off"


def recorded_holds(path):
    """Replay contemporaneous fresh-read denials, separately from snapshot eligibility.

    Only the note itself is evidence, not a later landing route, switch or rating.
    The shared merge helper can serve more than one lane.
    """
    with ZipFile(path) as zip:
        for name in sorted(zip.namelist()):
            match = re.fullmatch(r'\.hobkin/work/([a-zA-Z0-9_-]+)/items\.jsonl', name)
            if not match:
                continue
            for line in zip.read(name).splitlines():
                if not line.strip():
                    continue
                event = json.loads(line)
                note = obj(event.get('yoloPull'))
                if note.get('why') != UNLISTED_OFF or not HEAD.fullmatch(str(note.get('head', ''))):
                    continue
                yield {'at': event['updatedAt'], 'project': match[1], 'item': event['id'], 'head': note['head'],
                       'holds': [], 'recordedRulesHold': UNLISTED_OFF}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archives', nargs='+', type=Path)
    parser.add_argument('--recorded-holds', action='store_true', help='one archive: exact unlisted-rules denial events')
    args = parser.parse_args()
    if args.recorded_holds and len(args.archives) != 1:
        parser.error('use one journal snapshot to avoid counting repeated events')
    extract = recorded_holds if args.recorded_holds else observations
    for archive in sorted(set(args.archives)):
        for row in extract(archive):
            print(json.dumps(row, separators=(',', ':')))


if __name__ == '__main__':
    main()
