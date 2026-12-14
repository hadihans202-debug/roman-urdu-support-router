import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { train } from '../src/model.mjs';
import { exportCsv, parseCsv } from '../src/csv.mjs';
import {
  buildReviewQueue, clearReview, exportReviewedLabels, filterReviewQueue, nextReviewKey,
  openWorkspace, queueSummary, reviewStatus, saveReview, serializeWorkspace,
} from '../src/review.mjs';

const cache = new URL('../', import.meta.url);
const read = (name) => readFile(new URL(name, cache), 'utf8');
const benchmarks = JSON.parse(await read('evaluation.json'));
const model = train((await read('data/train.jsonl')).trim().split(/\r?\n/).map((line) => JSON.parse(line)));
model.thresholds = benchmarks.reviewPolicy;
const input = [
  { id: 'same', message: 'duplicate payment means my card was charged twice' },
  { id: 'same', message: 'thanks got it' },
  { id: 'rear', message: 'password reset ka link expire ho gaya aur login nahi hota' },
];
const reviewedAt = '2026-12-14T12:00:00.000Z';
const modelId = 'router-test-model';
const create = () => buildReviewQueue(input, model);

test('next pending respects search and status even when the saved row leaves the view', () => {
  const rows = create();
  assert.equal(nextReviewKey(rows, 2, 'pending', ' SAME '), 1);
  assert.equal(nextReviewKey(rows, 1, 'model_review', 'thanks'), 2);
  assert.equal(nextReviewKey(rows, 1, 'model_review', 'password'), null);
  rows[1] = saveReview(rows[1], { finalRoute: 'review', note: '', reviewedAt });
  assert.equal(nextReviewKey(rows, 2, 'pending'), 3);
  assert.equal(nextReviewKey(rows, 2, 'pending', 'same'), 1);
  assert.equal(nextReviewKey(rows, 2, 'model_review'), null);
  assert.equal(nextReviewKey(rows, 1, 'confirmed'), null);
});

test('human corrections require reasons and do not change immutable model evidence', () => {
  const [original] = create();
  assert.equal(original.result.intent, 'billing_refund');
  assert.equal(reviewStatus(original), 'pending');
  assert.throws(() => saveReview(original, { finalRoute: 'review', note: '   ', reviewedAt }), /Explain why/);
  assert.throws(() => saveReview(original, { finalRoute: '__proto__', note: 'yes', reviewedAt }), /valid final queue/);
  assert.throws(() => saveReview(original, { finalRoute: 'billing_refund', note: '', reviewedAt: 'bad' }), /timestamp/);
  const corrected = saveReview(original, { finalRoute: 'review', note: 'No verified payment record.', reviewedAt });
  assert.strictEqual(original.result, corrected.result);
  assert.equal(original.review, null);
  assert.equal(corrected.review.finalRoute, 'review');
  assert.equal(reviewStatus(corrected), 'corrected');
  assert.equal(reviewStatus(clearReview(corrected)), 'pending');
});

test('counts and filters original abstentions, confirmed decisions, and overrides separately', () => {
  const rows = create();
  rows[0] = saveReview(rows[0], { finalRoute: 'billing_refund', note: '', reviewedAt });
  rows[1] = saveReview(rows[1], { finalRoute: 'human_handoff', note: 'Conversation requires a call back.', reviewedAt });
  assert.deepEqual(queueSummary(rows), {
    total: 3, modelAbstained: 1, reviewed: 2, pending: 1, confirmed: 1, corrected: 1, finalizedToReview: 0,
  });
  assert.deepEqual(filterReviewQueue(rows, 'model_review').map(({ key }) => key), [2]);
  assert.deepEqual(filterReviewQueue(rows, 'all', 'SAME').map(({ key }) => key), [1, 2]);
  assert.deepEqual(filterReviewQueue(rows, 'confirmed', 'same').map(({ key }) => key), [1]);
  assert.deepEqual(filterReviewQueue(rows, 'corrected', 'different').map(({ key }) => key), []);
  assert.equal(nextReviewKey(rows, 2), 3);
  assert.equal(nextReviewKey(rows, 3), null);
});

test('versioned workspace round trip retains human labels and duplicate public IDs', () => {
  const rows = create();
  rows[1] = saveReview(rows[1], { finalRoute: 'account_access', note: 'Context outside this excerpt confirms locked account.', reviewedAt });
  const serialized = serializeWorkspace(rows, modelId);
  assert.deepEqual(openWorkspace(serialized, model, modelId), rows);
  assert.throws(() => openWorkspace(serialized, model, 'wrong-version'), /different model/);
  assert.throws(() => openWorkspace('not json', model, modelId), /not valid/);
  const tampered = JSON.parse(serialized);
  tampered.rows[0].originalRoute = 'review';
  assert.throws(() => openWorkspace(JSON.stringify(tampered), model, modelId), /no longer matches row 1/);
  tampered.rows[0].originalRoute = 'billing_refund';
  delete tampered.rows[1].review.reviewedAt;
  assert.throws(() => openWorkspace(JSON.stringify(tampered), model, modelId), /incomplete on row 2/);
});

test('audit CSV preserves model columns and includes only explicitly chosen final routes', () => {
  const rows = create();
  rows[1] = saveReview(rows[1], { finalRoute: 'human_handoff', note: '=a spreadsheet formula', reviewedAt });
  const csv = exportCsv(rows);
  assert.equal(parseCsv(csv).length, rows.length);
  assert.match(csv, /"route","queue","reason","best_match","match_score","score_gap","review_status","final_route"/);
  const batches = csv.split('\r\n');
  assert.match(batches[1], /"pending","","","",""/);
  assert.ok(batches[2].includes('"corrected","human_handoff","Live support","\'=a spreadsheet formula"'));
});

test('labels output contains only verified decisions and excludes private reviewer notes', () => {
  const rows = create();
  rows[1] = saveReview(rows[1], { finalRoute: 'human_handoff', note: 'Private account transcript reference.', reviewedAt });
  const exportRows = exportReviewedLabels(rows, modelId).trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(exportRows, [{
    schema: 'roman-urdu-reviewed-label/v1', modelId, id: 'same', row: 2,
    message: input[1].message, intent: 'human_handoff', originalIntent: 'review',
    reviewStatus: 'corrected', reviewedAt,
  }]);
  assert.equal(exportReviewedLabels(create(), modelId), '');
});
