"""Versioned experiments against a frozen participant validation set."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import uuid

import numpy as np
from classifier import (ROOT, FEATURES, PRE_BOLUS_FEATURES, BOLUS_CURVE_FEATURES, PER_TYPE_FEATURES, PER_TYPE_SIGNAL_FEATURES,
                        SIGNAL_MODEL_FEATURES, read_rows,
                        matrix, fit, predict, metrics, train_per_type, score_rows, decisions, ranking)

EXTENDED = {'pre-bolus': PRE_BOLUS_FEATURES, 'bolus-curve': BOLUS_CURVE_FEATURES, 'per-type': PER_TYPE_FEATURES,
            'per-type-signals': PER_TYPE_SIGNAL_FEATURES}
PER_TYPE_SETS = {'per-type': BOLUS_CURVE_FEATURES, 'per-type-signals': SIGNAL_MODEL_FEATURES}


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, allow_nan=False).encode()).hexdigest()


def canonical(rows, features=FEATURES):
    return sorted([{'id': r['id'], 'patient': r['patient'], 'labels': sorted(r['labels']),
                    'features': {f: r['features'].get(f) for f in features}} for r in rows],
                  key=lambda r: r['id'])


def write_new(path, value):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with path.open('x') as stream:
        path.chmod(0o600)
        stream.write(json.dumps(value, indent=2, allow_nan=False) + '\n')


def initialize(rows, validation, reserved):
    validation, reserved = sorted(set(validation)), sorted(set(reserved))
    known = {r['patient'] for r in rows}
    if not validation or set(validation) & set(reserved):
        raise ValueError('Validation must be nonempty and disjoint from reserved participants.')
    if not set(validation) <= known:
        raise ValueError('Validation participants must exist in eligible data.')
    training = [r for r in rows if r['patient'] not in validation + reserved]
    if not training:
        raise ValueError('No training episodes remain.')
    frozen = canonical([r for r in rows if r['patient'] in validation])
    labels = sorted({l for r in training + frozen for l in r['labels']})
    return {'version': 1, 'features': FEATURES, 'labels': labels,
            'validation_patients': validation, 'reserved_patients': reserved,
            'validation_rows': frozen,
            'created_at': datetime.now(timezone.utc).isoformat(),
            'policy': 'New participants train; all validation/reserved participant episodes excluded from training.'}


def partition(rows, manifest):
    if manifest['version'] != 1 or manifest['features'] != FEATURES:
        raise ValueError('Incompatible benchmark schema; create a separate benchmark directory.')
    current = {r['id']: r for r in canonical(rows)}
    frozen = manifest['validation_rows']
    for r in frozen:
        if current.get(r['id']) != r:
            raise ValueError('Frozen validation episode changed or is no longer eligible: ' + r['id']
                             + '. Create a new benchmark; previous scores are not comparable.')
    excluded = set(manifest['validation_patients'] + manifest['reserved_patients'])
    training = canonical([r for r in rows if r['patient'] not in excluded])
    if not training:
        raise ValueError('No eligible training episodes.')
    return training, frozen


def expanded_validation(rows, manifest, features=PRE_BOLUS_FEATURES):
    # First validate the original frozen labels, IDs and baseline features.
    partition(rows, manifest)
    ids = {r['id'] for r in manifest['validation_rows']}
    selected = [r for r in rows if r['id'] in ids]
    return {'benchmark_sha256': digest(manifest), 'features': features,
            'rows': canonical(selected, features),
            'context_hashes': {r['id']: r.get('context_sha256') for r in selected}}


def evaluate(rows, manifest, feature_set='baseline', supplement=None):
    training, validation = partition(rows, manifest)
    features = FEATURES
    if feature_set in EXTENDED:
        features = EXTENDED[feature_set]
        expected = expanded_validation(rows, manifest, features)
        if supplement != expected:
            raise ValueError('Expanded validation context changed; create a separate benchmark.')
        train_ids = {r['id'] for r in training}
        training = canonical([r for r in rows if r['id'] in train_ids], features)
        validation = supplement['rows']
    elif feature_set != 'baseline':
        raise ValueError('Unknown feature set.')
    labels = manifest['labels']
    target = lambda data: np.array([[int(l in r['labels']) for l in labels] for r in data])
    y_train, y_val = target(training), target(validation)
    if feature_set in PER_TYPE_SETS:
        model = {**train_per_type(training, labels, features=PER_TYPE_SETS[feature_set]), 'training_snapshot_sha256': digest(training)}
        protocol = ('fixed validation; one model per episode type; labels with <%d positives per type not modeled; '
                    'per-label thresholds from leave-one-participant-out on training only; L2=0.1' % model['min_support'])
    else:
        model = {'version': 1, 'features': features, 'labels': labels, 'threshold': 0.5,
                 'training_snapshot_sha256': digest(training), **fit(matrix(training, features), y_train)}
        protocol = 'fixed validation; threshold=0.5; L2=0.1; 3000 gradient steps'
    scores = score_rows(model, validation)
    chosen = decisions(model, scores)
    thresholds = model.get('thresholds') or {l: 0.5 for l in labels}
    majority = np.tile(y_train.mean(axis=0) >= .5, (len(validation), 1))
    frequent = np.zeros_like(y_val, dtype=bool)
    frequent[:, int(y_train.sum(axis=0).argmax())] = True
    report = {'benchmark_sha256': digest(manifest), 'training_snapshot_sha256': digest(training),
              'feature_set': feature_set, 'feature_count': len(features),
              'validation_input_sha256': digest(validation),
              'train_episodes': len(training), 'validation_episodes': len(validation),
              'train_patients': sorted({r['patient'] for r in training}),
              'validation_patients': manifest['validation_patients'],
              'reserved_patients': manifest['reserved_patients'], 'labels': labels,
              'classifier': {**metrics(y_val, chosen, labels), **ranking(y_val, scores)},
              'thresholds': thresholds,
              'majority_baseline': metrics(y_val, majority, labels),
              'most_frequent_label_baseline': metrics(y_val, frequent, labels),
              'per_participant': {},
              'training_label_support': {l: int(y_train[:, j].sum()) for j, l in enumerate(labels)},
              'unscored_new_training_labels': sorted({l for r in training for l in r['labels']} - set(labels)),
              'excluded_episodes': len(rows) - len(training) - len(validation),
              'protocol': protocol,
              'limitations': ['Repeated validation is development feedback, not a final unbiased test.',
                             'Reserved participants are neither trained on nor scored here.',
                             'Unassigned labels are assumed negative; rare labels have unstable scores.']}
    for p in manifest['validation_patients']:
        mask = np.array([r['patient'] == p for r in validation])
        report['per_participant'][p] = metrics(y_val[mask], chosen[mask], labels)
    predictions = [{'episode_id': r['id'], 'patient_id': r['patient'], 'actual': r['labels'],
                    'probabilities': dict(zip(labels, s.tolist())), 'thresholds': thresholds}
                   for r, s in zip(validation, scores)]
    return model, report, predictions, training


def compare(report, previous):
    if previous['benchmark_sha256'] != report['benchmark_sha256']:
        raise ValueError('Cannot compare different benchmarks.')
    return {'previous_run': previous['run_id'],
            'metric_deltas': {k: report['classifier'][k] - previous['classifier'][k]
                              for k in ['macro_f1', 'micro_f1', 'exact_match']},
            'per_label_f1_deltas': {l: report['classifier']['per_label'][l]['f1']
                                   - previous['classifier']['per_label'][l]['f1'] for l in report['labels']},
            'note': 'Positive deltas are descriptive; they do not establish statistical significance.'}


def history(output):
    reports = [json.loads(p.read_text()) for p in sorted((output / 'runs').glob('*/report.json'))]
    return reports


def run(rows, manifest, output, feature_set='baseline'):
    supplement = None
    if feature_set in EXTENDED:
        features = EXTENDED[feature_set]
        path = output / (feature_set + '-validation-' + digest(manifest) + '.json')
        if not path.exists():
            write_new(path, expanded_validation(rows, manifest, features))
        supplement = json.loads(path.read_text())
    model, report, predictions, training = evaluate(rows, manifest, feature_set, supplement)
    run_id = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ') + '-' + uuid.uuid4().hex[:8]
    report.update(run_id=run_id, created_at=datetime.now(timezone.utc).isoformat())
    sources = {name: (Path(__file__).parent / name).read_text()
               for name in ['classifier.py', 'experiments.py']}
    for name in ['scripts/classifier-data.mjs', 'server/annotation-export.mjs', 'server/classifier-features.mjs', 'src/episode-timeline.js']:
        sources[name] = (ROOT / name).read_text()
    report['implementation_sha256'] = digest(sources)
    previous = [r for r in history(output) if r['benchmark_sha256'] == report['benchmark_sha256']]
    report['comparison'] = compare(report, previous[-1]) if previous else None
    destination = output / 'runs' / run_id
    destination.mkdir(parents=True, exist_ok=False, mode=0o700)
    if supplement:
        write_new(destination / 'validation-inputs.json', supplement)
    # Report is the completion marker: interrupted runs are not included in history.
    for name, value in [('model', model), ('predictions', predictions), ('training-rows', training),
                        ('benchmark', manifest), ('report', report)]:
        write_new(destination / (name + '.json'), value)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', type=Path, default=ROOT / '.private/annotations/episodes.sqlite')
    parser.add_argument('--output', type=Path, default=ROOT / '.private/classifier-experiments')
    parser.add_argument('--init', action='store_true', help='Create a benchmark once, then run its first experiment')
    parser.add_argument('--validation-patient', action='append', default=[])
    parser.add_argument('--reserve-patient', action='append', default=[])
    parser.add_argument('--history', action='store_true')
    parser.add_argument('--feature-set', choices=['baseline', 'pre-bolus', 'bolus-curve', 'per-type', 'per-type-signals'], default='per-type-signals',
                        help='Per type with rule signals (default), per episode type with tuned thresholds (default), bolus curve, pre-bolus or original baseline')
    parser.add_argument('--benchmark', help='Benchmark JSON filename within output directory')
    parser.add_argument('--activate', action='store_true', help='Use this benchmark for subsequent default runs')
    args = parser.parse_args()
    if args.history:
        for r in history(args.output):
            print(json.dumps({'run_id': r['run_id'], 'benchmark': r['benchmark_sha256'][:12],
                              'training': r['train_episodes'], 'classifier': {k: r['classifier'][k]
                              for k in ['macro_f1', 'micro_f1', 'exact_match', 'top3_hit'] if k in r['classifier']},
                              'feature_set': r.get('feature_set')}))
        return
    rows = read_rows(args.database)
    active_path = args.output / 'active-benchmark.json'
    name = args.benchmark or (json.loads(active_path.read_text())['filename'] if active_path.exists() else 'benchmark.json')
    if Path(name).name != name or not name.endswith('.json'):
        parser.error('Benchmark must be a JSON filename within the output directory.')
    path = args.output / name
    if args.init:
        write_new(path, initialize(rows, args.validation_patient, args.reserve_patient))
    elif args.validation_patient or args.reserve_patient:
        parser.error('Split options require --init; existing benchmarks are immutable.')
    if not path.exists():
        parser.error('Initialize a benchmark first with --init --validation-patient ID [--reserve-patient ID].')
    report = run(rows, json.loads(path.read_text()), args.output, args.feature_set)
    if args.activate:
        temporary = args.output / ('active-' + uuid.uuid4().hex + '.json')
        write_new(temporary, {'filename': name})
        temporary.replace(active_path)
    print(json.dumps({'run_id': report['run_id'], 'train_episodes': report['train_episodes'],
                      'validation_episodes': report['validation_episodes'],
                      'scores': {k: report['classifier'][k] for k in ['macro_f1', 'micro_f1', 'exact_match',
                                                                       'top1_hit', 'top3_hit', 'recall_at_3']},
                      'comparison': report['comparison']}, indent=2))


if __name__ == '__main__':
    main()
