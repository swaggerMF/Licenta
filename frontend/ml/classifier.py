"""Local retrospective multi-label baseline. No annotation writes or network calls."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
FEATURES = [
    'initial_glucose', 'min_glucose', 'max_glucose', 'duration_minutes',
    'slope_mean_mg_dl_min', 'slope_min_mg_dl_min', 'slope_max_mg_dl_min',
    'observed_minutes_above_180', 'observed_minutes_below_70',
    'cgm_observed_interval_minutes', 'missing_cgm_percentage',
    'recorded_bolus_count_pre_60m', 'recorded_bolus_count_pre_240m',
    'recorded_bolus_units_pre_240m', 'recorded_carbs_g_pre_240m',
    'minutes_since_last_recorded_bolus_within_240m',
    'minutes_since_last_recorded_carbs_within_240m',
]
PRE_BOLUS_FEATURES = FEATURES + ['bolus_anchor_offset_minutes', 'bolus_anchor_units', 'glucose_before_bolus'] + [
    f'pre_bolus_{name}_{window}m' for window in [30, 60]
    for name in ['delta', 'slope', 'coverage', 'rising_fraction']]
BOLUS_CURVE_FEATURES = PRE_BOLUS_FEATURES + [
    'post_bolus_coverage_240m', 'post_bolus_peak_rise_120m', 'post_bolus_time_to_peak_120m',
    'post_bolus_max_rise_slope_120m', 'post_bolus_return_within_30_240m', 'post_bolus_time_to_return_240m',
    'post_bolus_end_delta_240m', 'post_bolus_hypo_observed_240m',
    'post_bolus_additional_bolus_count_240m', 'post_bolus_recorded_carbs_count_240m']

# Rule signals from src/episode-timeline.js (SIGNAL_CODES), 0/1 per episode.
SIGNAL_FEATURES = ['signal_' + c.lower() for c in [
    'NO_BOLUS', 'LATE_BOLUS', 'BOLUS_AT_LOW', 'TOO_MUCH_INSULIN', 'SPIKE_THEN_LOW', 'EARLY_BOLUS', 'TOO_LITTLE_INSULIN',
    'GOOD_DOSE_SPIKE', 'HYPO_MEAL_LATE_BOLUS', 'HYPO_TREATMENT_RISE', 'UNRECORDED_RISE', 'STACKED_INSULIN']]
SIGNAL_MODEL_FEATURES = BOLUS_CURVE_FEATURES + SIGNAL_FEATURES


# Vlad's own CareLink episodes are the external test set: never trained on, never suggested.
EXTERNAL_TEST_DATASETS = {'carelink_personal'}


def read_rows(database, include_external=False):
    with sqlite3.connect(Path(database).resolve().as_uri() + '?mode=ro', uri=True) as conn:
        docs = []
        for raw, linkage in conn.execute('SELECT document, linkage_status FROM episodes ORDER BY id'):
            d = json.loads(raw)
            if d.get('source_dataset_id') in EXTERNAL_TEST_DATASETS and not include_external:
                continue
            if (d.get('annotation_status') == 'reviewed' and linkage == 'current'
                    and d.get('annotations') and all(a.get('reviewed') for a in d['annotations'])):
                if not d.get('patient_id') or 'unknown' in d['patient_id'].lower():
                    raise ValueError('Resolve unknown patient identities before evaluation.')
                docs.append(d)
    result = subprocess.run(['node', str(ROOT / 'scripts/classifier-data.mjs')],
                            input=json.dumps(docs), text=True, capture_output=True, check=True)
    return json.loads(result.stdout)


def matrix(rows, features=FEATURES):
    return np.array([[r['features'].get(f) if r['features'].get(f) is not None else np.nan
                      for f in features] for r in rows], dtype=float)


def transform(x, preprocessing=None):
    missing = ~np.isfinite(x)
    if preprocessing is None:
        medians = [float(np.median(x[~missing[:, j], j])) if (~missing[:, j]).any() else 0.
                   for j in range(x.shape[1])]
        filled = np.where(missing, medians, x)
        preprocessing = {'median': medians, 'mean': filled.mean(axis=0).tolist(),
                         'scale': np.maximum(filled.std(axis=0), 1e-8).tolist()}
    filled = np.where(missing, preprocessing['median'], x)
    scaled = (filled - preprocessing['mean']) / preprocessing['scale']
    return np.column_stack([np.ones(len(x)), scaled, missing.astype(float)]), preprocessing


def sigmoid(x):
    return 1 / (1 + np.exp(-np.clip(x, -40, 40)))


def fit(x, y):
    z, prep = transform(x)
    weights = np.zeros((z.shape[1], y.shape[1]))
    # Fixed hyperparameters, no tuning on evaluation participants. L2 excludes intercept.
    penalty = 0.1
    step = 1 / (0.25 * np.linalg.norm(z, 2) ** 2 / len(z) + penalty)
    for _ in range(3000):
        gradient = z.T @ (sigmoid(z @ weights) - y) / len(z)
        gradient[1:] += penalty * weights[1:]
        weights -= step * gradient
    constants = [float(y[:, j].mean()) if len(np.unique(y[:, j])) == 1 else None
                 for j in range(y.shape[1])]
    return {'preprocessing': prep, 'weights': weights.tolist(), 'constants': constants}


def predict(model, x):
    z, _ = transform(x, model['preprocessing'])
    probabilities = sigmoid(z @ np.array(model['weights']))
    for j, value in enumerate(model['constants']):
        if value is not None:
            probabilities[:, j] = value
    return probabilities


EPISODE_TYPES = ['HYPER', 'HYPO']
# Stored in canonical rows/supplements, but used for routing, never as a numeric input.
PER_TYPE_FEATURES = BOLUS_CURVE_FEATURES + ['episode_type']
PER_TYPE_SIGNAL_FEATURES = SIGNAL_MODEL_FEATURES + ['episode_type']
MIN_SUPPORT = 3
# With fewer positives the out-of-fold F1 curve is noise (e.g. 3 positives tuned a 0.05
# threshold that fired on most HYPER episodes); such labels keep the 0.5 default.
MIN_TUNING_POSITIVES = 8
THRESHOLD_GRID = [round(t, 2) for t in np.arange(0.05, 0.95, 0.05)]


def fit_per_type(rows, labels, features=BOLUS_CURVE_FEATURES, min_support=MIN_SUPPORT):
    """One multi-label model per detected episode type (HYPER/HYPO).

    The episode type is known from detection, so hyper-only labels cannot be proposed for
    a hypo and vice versa. Labels with fewer than `min_support` positives within a type are
    not modeled for that type (probability 0); they remain available for manual annotation.
    """
    submodels = {}
    for kind in EPISODE_TYPES:
        subset = [r for r in rows if r['features'].get('episode_type') == kind]
        if not subset:
            continue
        y = np.array([[int(l in r['labels']) for l in labels] for r in subset])
        kept = [l for j, l in enumerate(labels) if y[:, j].sum() >= min_support]
        if not kept:
            continue
        columns = [labels.index(l) for l in kept]
        submodels[kind] = {'labels': kept, 'episodes': len(subset),
                           **fit(matrix(subset, features), y[:, columns])}
    return {'submodels': submodels}


def predict_per_type(model, rows):
    labels, result = model['labels'], np.zeros((len(rows), len(model['labels'])))
    for kind, sub in model['submodels'].items():
        index = [i for i, r in enumerate(rows) if r['features'].get('episode_type') == kind]
        if not index:
            continue
        scores = predict(sub, matrix([rows[i] for i in index], model['features']))
        for k, label in enumerate(sub['labels']):
            result[index, labels.index(label)] = scores[:, k]
    return result


def tune_thresholds(rows, labels, features=BOLUS_CURVE_FEATURES, min_support=MIN_SUPPORT):
    """Per-label threshold from leave-one-participant-out predictions on training rows only.

    Validation/reserved participants are never seen here. Labels without a useful
    out-of-fold signal keep 0.5.
    """
    patients = sorted({r['patient'] for r in rows})
    y = np.array([[int(l in r['labels']) for l in labels] for r in rows])
    if len(patients) < 2:
        return {l: 0.5 for l in labels}
    scores = np.zeros_like(y, dtype=float)
    for patient in patients:
        held = [i for i, r in enumerate(rows) if r['patient'] == patient]
        fold = {'features': features, 'labels': labels,
                **fit_per_type([r for r in rows if r['patient'] != patient], labels, features, min_support)}
        scores[held] = predict_per_type(fold, [rows[i] for i in held])
    thresholds = {}
    for j, label in enumerate(labels):
        best_f1, best = 0., 0.5
        if int(y[:, j].sum()) < MIN_TUNING_POSITIVES:
            thresholds[label] = best
            continue
        for t in THRESHOLD_GRID:
            predicted = scores[:, j] >= t
            tp = int((predicted & (y[:, j] == 1)).sum())
            f1 = 2 * tp / max(1, int(predicted.sum()) + int(y[:, j].sum()))
            if f1 > best_f1 + 1e-9:
                best_f1, best = f1, t
        thresholds[label] = best
    return thresholds


def train_per_type(rows, labels, min_support=MIN_SUPPORT, features=BOLUS_CURVE_FEATURES):
    return {'version': 2, 'kind': 'per-episode-type', 'features': features,
            'labels': labels, 'min_support': min_support,
            'thresholds': tune_thresholds(rows, labels, features, min_support),
            **fit_per_type(rows, labels, features, min_support)}


def score_rows(model, rows):
    if model.get('version') == 2:
        return predict_per_type(model, rows)
    return predict(model, matrix(rows, model['features']))


def decisions(model, scores):
    thresholds = model.get('thresholds') or {l: model.get('threshold', 0.5) for l in model['labels']}
    return scores >= np.array([thresholds[l] for l in model['labels']])


def ranking(y, scores):
    """How useful the ranked list is for approve/reject review."""
    order = np.argsort(-scores, axis=1)
    has = y.sum(axis=1) > 0
    if not has.any():
        return {'top1_hit': 0., 'top3_hit': 0., 'recall_at_3': 0.}
    return {'top1_hit': float(np.mean([y[i, order[i, 0]] for i in np.where(has)[0]])),
            'top3_hit': float(np.mean([y[i, order[i, :3]].max() for i in np.where(has)[0]])),
            'recall_at_3': float(sum(y[i, order[i, :3]].sum() for i in range(len(y))) / max(1, y.sum()))}


def metrics(y, predictions, labels):
    tp = ((y == 1) & predictions).sum(axis=0)
    fp = ((y == 0) & predictions).sum(axis=0)
    fn = ((y == 1) & ~predictions).sum(axis=0)
    divide = lambda a, b: np.divide(a, b, out=np.zeros_like(a, dtype=float), where=b != 0)
    f1 = divide(2 * tp, 2 * tp + fp + fn)
    return {'macro_f1': float(f1.mean()),
            'micro_f1': float(2 * tp.sum() / max(1, (2 * tp + fp + fn).sum())),
            'exact_match': float((y == predictions).all(axis=1).mean()),
            'per_label': {label: {'support': int(y[:, j].sum()),
                                   'precision': float(divide(tp, tp + fp)[j]),
                                   'recall': float(divide(tp, tp + fn)[j]), 'f1': float(f1[j])}
                          for j, label in enumerate(labels)}}


def train(rows):
    if not rows:
        raise ValueError('No eligible approved episodes.')
    patients = np.array([r['patient'] for r in rows])
    groups = sorted(set(patients))
    if len(groups) < 2:
        raise ValueError('At least two known participants required for patient-held-out evaluation.')
    labels = sorted({label for r in rows for label in r['labels']})
    x = matrix(rows)
    y = np.array([[int(label in r['labels']) for label in labels] for r in rows])
    probabilities = np.zeros_like(y, dtype=float)
    baseline = np.zeros_like(y, dtype=bool)
    most_frequent = np.zeros_like(y, dtype=bool)
    folds = []
    for patient in groups:
        test = patients == patient
        training = ~test
        probabilities[test] = predict(fit(x[training], y[training]), x[test])
        baseline[test] = y[training].mean(axis=0) >= 0.5
        most_frequent[test, int(y[training].sum(axis=0).argmax())] = True
        folds.append({'test_patient': patient, 'train_episodes': int(training.sum()),
                      'test_episodes': int(test.sum()),
                      'labels_absent_from_training': [l for j, l in enumerate(labels) if not y[training, j].any()],
                      'metrics': metrics(y[test], probabilities[test] >= 0.5, labels)})
    report = {'created_at': datetime.now(timezone.utc).isoformat(), 'episodes': len(rows),
              'participants': len(groups), 'labels': labels,
              'snapshot_sha256': hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest(),
              'evaluation': 'leave-one-participant-out; threshold=0.5; fixed L2=0.1',
              'classifier': metrics(y, probabilities >= 0.5, labels),
              'majority_baseline': metrics(y, baseline, labels),
              'most_frequent_label_baseline': metrics(y, most_frequent, labels), 'folds': folds,
              'label_patient_counts': {l: len({r['patient'] for r in rows if l in r['labels']}) for l in labels},
              'limitations': ['Exploratory retrospective evaluation, not clinical validation.',
                             'Unassigned labels are treated as negatives; annotation completeness is assumed.',
                             'Rare labels and only a few participants make scores unstable.',
                             'Context hypotheses may not be identifiable from recorded numeric features.']}
    model = {'version': 1, 'features': FEATURES, 'labels': labels, 'threshold': 0.5,
             'training_snapshot_sha256': report['snapshot_sha256'], **fit(x, y)}
    predictions = [{'episode_id': r['id'], 'patient_id': r['patient'], 'actual': r['labels'],
                    'probabilities': dict(zip(labels, probabilities[i].tolist()))} for i, r in enumerate(rows)]
    return model, report, predictions


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', type=Path, default=ROOT / '.private/annotations/episodes.sqlite')
    parser.add_argument('--output', type=Path, default=ROOT / '.private/classifier')
    parser.add_argument('--predict', type=Path, help='JSON array of feature rows; requires existing model.json')
    args = parser.parse_args()
    if args.predict:
        model = json.loads((args.output / 'model.json').read_text())
        if model['version'] not in [1, 2] or model['features'] not in [FEATURES, PRE_BOLUS_FEATURES, BOLUS_CURVE_FEATURES, SIGNAL_MODEL_FEATURES]:
            raise ValueError('Incompatible model feature schema.')
        rows = json.loads(args.predict.read_text())
        scores = score_rows(model, rows)
        chosen = decisions(model, scores)
        print(json.dumps([{'episode_id': r['id'], 'probabilities': dict(zip(model['labels'], p.tolist())),
                           'labels': [l for l, v in zip(model['labels'], c) if v]}
                          for r, p, c in zip(rows, scores, chosen)], indent=2))
        return
    model, report, predictions = train(read_rows(args.database))
    args.output.mkdir(parents=True, exist_ok=True, mode=0o700)
    for name, data in [('model', model), ('report', report), ('held-out-predictions', predictions)]:
        path = args.output / (name + '.json')
        path.write_text(json.dumps(data, indent=2, allow_nan=False) + '\n')
        path.chmod(0o600)
    print(json.dumps({k: report[k] for k in ['episodes', 'participants', 'classifier', 'majority_baseline']}, indent=2))


if __name__ == '__main__':
    main()
