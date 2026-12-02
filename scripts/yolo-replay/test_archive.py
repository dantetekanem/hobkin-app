import json
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

from archive import observations, recorded_holds, UNLISTED_OFF


class ArchiveTest(unittest.TestCase):
    def snapshot(self, mode, unit, overrides=None, day='27'):
        branch = 'hobkin/example'
        url = 'https://private.invalid/pull/1'
        item = {'id': 'item-1', 'branch': branch, 'pr': url, 'state': 'pr', 'title': 'private'}
        survey = {'kind': 'pr', 'branch': branch, 'url': url, 'sha': 'a' * 40, **unit}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / f'hobkin-backup-2026-11-{day}T01-18-47.zip'
            with ZipFile(path, 'w') as zip:
                for name, value in {
                    'mode.json': mode,
                    'unmerged.json': {'projects': {'app': {'open': [survey]}}},
                }.items():
                    zip.writestr('.hobkin/work/' + name, json.dumps(value))
                zip.writestr('.hobkin/work/projects.jsonl', json.dumps({'slug': 'app', 'state': 'chosen'}))
                zip.writestr('.hobkin/work/app/items.jsonl', '\n'.join(map(json.dumps, [item, {'id': 'item-1', **(overrides or {})}])))
            return list(observations(path))

    def test_rule_denial_uses_event_time_not_the_eventual_merge(self):
        head = 'b' * 40
        at = '2026-11-26T22:00:00.000Z'
        events = [{'id': 'a', 'state': 'pr', 'branch': 'hobkin/x', 'pr': 'https://example.invalid/pull/3'},
                  {'id': 'a', 'updatedAt': at, 'yoloPull': {'head': head, 'why': UNLISTED_OFF}},
                  {'id': 'a', 'state': 'merged', 'landed': {'route': 'proof'}}]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'hobkin-backup-2026-11-27T01-18-47.zip'
            with ZipFile(path, 'w') as zip:
                zip.writestr('.hobkin/work/proj/items.jsonl', '\n'.join(map(json.dumps, events)))
            self.assertEqual(list(recorded_holds(path)), [{'at': at, 'project': 'proj', 'item': 'a', 'head': head,
                             'holds': [], 'recordedRulesHold': UNLISTED_OFF}])

    def test_defaults_and_sanitization(self):
        rows = self.snapshot({}, {'ci': 'none'})
        self.assertEqual(rows, [{'at': '2026-11-27T01:18:47Z', 'project': 'app', 'item': 'item-1', 'head': 'a' * 40,
                                 'holds': ['global-off', 'merge-pulls-off', 'missing-rating', 'no-ci']}])

    def test_project_override_and_switch(self):
        rows = self.snapshot({'yolo': {'on': True, 'rules': {'mergePulls': False}}, 'yoloProjects': {},
                              'yoloProjectRules': {'app': {'mergePulls': True}}}, {'ci': 'passing'})
        self.assertEqual(rows[0]['holds'], ['project-off', 'missing-rating'])

    def test_legacy_project_switch_and_invalid_override(self):
        mode = {'yolo': {'on': True, 'rules': {'mergePulls': True}},
                'yoloProjectRules': {'app': {'mergePulls': 'false'}}}
        rows = self.snapshot(mode, {'ci': 'passing'})
        self.assertEqual(rows[0]['holds'], ['project-off', 'missing-rating'])
        rows = self.snapshot(mode, {'ci': 'passing'}, {'key': 'yolo:ready'})
        self.assertEqual(rows[0]['holds'], ['missing-rating'])

    def test_rating_requires_exact_head_and_change_review(self):
        review = {'by': 'change-review', 'head': 'a' * 40,
                  'scores': {key: {'score': 9} for key in ('coverage', 'proof', 'safety', 'visibility', 'rollback')}}
        mode = {'yolo': {'on': True, 'rules': {'mergePulls': True}}, 'yoloProjects': {'app': True}}
        self.assertEqual(self.snapshot(mode, {'ci': 'passing'}, {'review': review})[0]['holds'], [])
        self.assertEqual(self.snapshot(mode, {'ci': 'passing', 'sha': 'b' * 40}, {'review': review})[0]['holds'], ['rating-head-mismatch'])
        review['by'] = 'hobkin'
        self.assertEqual(self.snapshot(mode, {'ci': 'passing'}, {'review': review})[0]['holds'], ['missing-rating'])

    def test_later_journal_update_cannot_enter_an_earlier_snapshot(self):
        with self.assertRaisesRegex(ValueError, 'after archive cutoff'):
            self.snapshot({}, {}, {'updatedAt': '2026-12-01T00:00:00.000Z', 'state': 'merged'})

    def test_closed_item_and_wrong_pull_not_candidates(self):
        self.assertEqual(self.snapshot({}, {}, {'state': 'done'}), [])
        self.assertEqual(self.snapshot({}, {'url': 'https://private.invalid/pull/2'}), [])

    def test_unknown_head_and_ci_not_invented(self):
        rows = self.snapshot({'yolo': {'on': True}, 'yoloProjects': {'app': True}}, {'sha': None})
        self.assertIsNone(rows[0]['head'])
        self.assertNotIn('no-ci', rows[0]['holds'])
        self.assertIn('missing-rating', rows[0]['holds'])


if __name__ == '__main__':
    unittest.main()
