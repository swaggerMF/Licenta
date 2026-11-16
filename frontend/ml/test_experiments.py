import copy
import json
from pathlib import Path
import tempfile
import unittest

from experiments import initialize, partition, evaluate, compare, run, history, write_new, expanded_validation


def rows():
    return [{'id': str(i), 'patient': str(i // 3), 'labels': ['a' if i % 2 else 'b'],
             'features': {'initial_glucose': 80 + i * 10}} for i in range(12)]


class ExperimentTests(unittest.TestCase):
    def setUp(self):
        self.data = rows()
        self.manifest = initialize(self.data, ['1'], ['2'])

    def test_excludes_entire_validation_and_reserved_patients(self):
        extra = [{'id': 'new-' + p, 'patient': p, 'labels': ['a'], 'features': {}}
                 for p in ['1', '2', 'new']]
        train, val = partition(self.data + extra, self.manifest)
        self.assertEqual({r['patient'] for r in train}, {'0', '3', 'new'})
        self.assertEqual(len(val), 3)
        self.assertEqual(len(train), 7)

    def test_frozen_data_changes_and_removals_rejected(self):
        changed = copy.deepcopy(self.data)
        changed[3]['labels'] = ['other']
        for data in [changed, self.data[:3] + self.data[4:]]:
            with self.assertRaisesRegex(ValueError, 'Frozen validation'):
                partition(data, self.manifest)

    def test_prospective_reserved_participant_never_enters_training(self):
        manifest = initialize(self.data, ['1'], ['future'])
        incoming = {'id': 'future-1', 'patient': 'future', 'labels': ['a'], 'features': {}}
        training, _ = partition(self.data + [incoming], manifest)
        self.assertNotIn('future', {r['patient'] for r in training})

    def test_reserved_changes_cannot_affect_fitted_model(self):
        model, report, _, _ = evaluate(self.data, self.manifest)
        changed = copy.deepcopy(self.data)
        for r in changed:
            if r['patient'] == '2':
                r['labels'] = ['secret']
                r['features']['initial_glucose'] = 99999
        other, other_report, _, _ = evaluate(changed, self.manifest)
        self.assertEqual(model, other)
        self.assertEqual(report['classifier'], other_report['classifier'])

    def test_history_is_append_only_and_comparison_checks_identity(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp)
            first = run(self.data, self.manifest, output)
            first_path = output / 'runs' / first['run_id'] / 'report.json'
            before = first_path.read_bytes()
            second = run(self.data, self.manifest, output)
            self.assertEqual(len(history(output)), 2)
            self.assertEqual(first_path.read_bytes(), before)
            self.assertEqual(second['comparison']['metric_deltas']['macro_f1'], 0)
            with self.assertRaises(FileExistsError):
                write_new(first_path, {})
            incompatible = dict(first, benchmark_sha256='different')
            with self.assertRaisesRegex(ValueError, 'different benchmarks'):
                compare(second, incompatible)

    def test_feature_extension_preserves_targets_and_rejects_context_drift(self):
        for row in self.data:
            row['features']['pre_bolus_delta_30m'] = 20
            row['context_sha256'] = 'original'
        supplement = expanded_validation(self.data, self.manifest)
        _, old, _, _ = evaluate(self.data, self.manifest)
        model, new, _, _ = evaluate(self.data, self.manifest, 'pre-bolus', supplement)
        self.assertEqual(old['benchmark_sha256'], new['benchmark_sha256'])
        self.assertEqual(old['labels'], new['labels'])
        self.assertEqual(old['validation_episodes'], new['validation_episodes'])
        self.assertIn('pre_bolus_delta_30m', model['features'])
        self.assertNotIn('1', new['train_patients'])
        self.assertNotIn('2', new['train_patients'])
        self.data[3]['context_sha256'] = 'changed'
        with self.assertRaisesRegex(ValueError, 'context changed'):
            evaluate(self.data, self.manifest, 'pre-bolus', supplement)

    def test_bolus_curve_runs_freeze_inputs_and_keep_baseline_models_usable(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp)
            baseline = run(self.data, self.manifest, output, 'baseline')
            extended = run(self.data, self.manifest, output, 'bolus-curve')
            self.assertEqual(extended['comparison']['previous_run'], baseline['run_id'])
            path = output / 'runs' / extended['run_id']
            model = json.loads((path / 'model.json').read_text())
            self.assertIn('post_bolus_return_within_30_240m', model['features'])
            self.assertTrue((path / 'validation-inputs.json').exists())
            changed = copy.deepcopy(self.data)
            changed[3]['features']['post_bolus_return_within_30_240m'] = 1
            with self.assertRaisesRegex(ValueError, 'context changed'):
                run(changed, self.manifest, output, 'bolus-curve')


    def test_per_type_run_freezes_episode_type_and_reports_ranking(self):
        for i, row in enumerate(self.data):
            row['features']['episode_type'] = 'HYPO' if i % 2 else 'HYPER'
        with tempfile.TemporaryDirectory() as tmp:
            report = run(self.data, self.manifest, Path(tmp), 'per-type')
            path = Path(tmp) / 'runs' / report['run_id']
            model = json.loads((path / 'model.json').read_text())
            self.assertEqual(model['version'], 2)
            self.assertEqual(set(report['thresholds']), set(report['labels']))
            self.assertIn('top3_hit', report['classifier'])
            frozen = json.loads((path / 'validation-inputs.json').read_text())
            self.assertTrue(all('episode_type' in r['features'] for r in frozen['rows']))
            self.assertNotIn('1', report['train_patients'])
            predictions = json.loads((path / 'predictions.json').read_text())
            self.assertEqual(set(predictions[0]['thresholds']), set(report['labels']))


if __name__ == '__main__':
    unittest.main()
