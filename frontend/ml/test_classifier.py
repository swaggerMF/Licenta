import unittest
import numpy as np
from classifier import (FEATURES, BOLUS_CURVE_FEATURES, fit, predict, train, transform, metrics,
                        train_per_type, score_rows, decisions, ranking)


class ClassifierTests(unittest.TestCase):
    def test_preprocessing_uses_training_only(self):
        _, prep = transform(np.array([[1., np.nan], [3., np.nan]]))
        before = repr(prep)
        z, _ = transform(np.array([[1000., 7.]]), prep)
        self.assertEqual(repr(prep), before)
        self.assertEqual(prep['median'], [2., 0.])
        self.assertTrue(np.isfinite(z).all())

    def test_learns_signal_and_handles_constant_labels(self):
        x = np.linspace(-3, 3, 60).reshape(-1, 1)
        y = np.column_stack([x[:, 0] > 0, np.zeros(60), np.ones(60)])
        p = predict(fit(x, y), x)
        self.assertGreater(((p[:, 0] >= .5) == y[:, 0]).mean(), .95)
        np.testing.assert_array_equal(p[:, 1], 0)
        np.testing.assert_array_equal(p[:, 2], 1)

    def test_patient_holdout_unseen_label_and_no_text_features(self):
        rows = [{'id': str(i), 'patient': str(i // 2),
                 'labels': ['rare'] if i < 2 else ['common'],
                 'features': {FEATURES[0]: 100, 'user_explanation': 'rare'}} for i in range(6)]
        model, report, predictions = train(rows)
        self.assertEqual(len(report['folds']), 3)
        self.assertNotIn('user_explanation', model['features'])
        self.assertEqual(report['folds'][0]['labels_absent_from_training'], ['rare'])
        for p in predictions[:2]:
            self.assertEqual(p['probabilities']['rare'], 0)
        self.assertEqual(report['folds'][0]['train_episodes'], 4)

    def test_known_metrics(self):
        result = metrics(np.array([[1], [0], [1]]), np.array([[True], [True], [False]]), ['a'])
        self.assertEqual(result['macro_f1'], .5)


    def test_per_type_routes_labels_and_tunes_thresholds_on_training_only(self):
        rows = []
        for i in range(40):
            hypo = i % 2 == 1
            label = ('deep' if i % 4 == 1 else 'shallow') if hypo else ('long' if i % 4 == 0 else 'short')
            rows.append({'id': str(i), 'patient': str(i % 5), 'labels': [label] + (['rare'] if i == 0 else []),
                         'features': {'episode_type': 'HYPO' if hypo else 'HYPER',
                                      'min_glucose': (50 if label == 'deep' else 65) if hypo else 150,
                                      'duration_minutes': 200 if label == 'long' else 40}})
        labels = ['deep', 'long', 'rare', 'shallow', 'short']
        model = train_per_type(rows, labels)
        self.assertEqual(model['features'], BOLUS_CURVE_FEATURES)
        self.assertNotIn('rare', model['submodels']['HYPER']['labels'])
        self.assertEqual(set(model['submodels']['HYPO']['labels']), {'deep', 'shallow'})
        self.assertEqual(set(model['thresholds']), set(labels))
        scores = score_rows(model, rows)
        hyper = np.array([r['features']['episode_type'] == 'HYPER' for r in rows])
        np.testing.assert_array_equal(scores[hyper][:, labels.index('deep')], 0)
        np.testing.assert_array_equal(scores[~hyper][:, labels.index('long')], 0)
        y = np.array([[int(l in r['labels']) for l in labels] for r in rows])
        chosen = decisions(model, scores)
        self.assertGreater((chosen[:, [0, 1, 3, 4]] == y[:, [0, 1, 3, 4]]).mean(), .9)
        self.assertEqual(ranking(y, scores)['top1_hit'], 1.)


if __name__ == '__main__':
    unittest.main()
