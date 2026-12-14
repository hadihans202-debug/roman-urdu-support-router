import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { classify, evaluate, tokens, train } from '../src/model.mjs';
import { exportCsv, parseCsv } from '../src/csv.mjs';

const home = new URL('../', import.meta.url);
const read = (name) => readFile(new URL(name, home), 'utf8');
const corpus = async (name) => (await read('data/' + name + '.jsonl')).trim().split(/\r?\n/).map((line) => JSON.parse(line));
const [training, development, holdout, saved, page] = await Promise.all([
  corpus('train'), corpus('development'), corpus('holdout'), read('evaluation.json').then(JSON.parse), read('index.html'),
]);
const model = { ...train(training), thresholds: { similarity: saved.reviewPolicy.similarity, margin: saved.reviewPolicy.margin } };

test('Latin variants normalize while maintaining original word evidence', () => {
  assert.deepEqual(tokens('Mere paysy sy cut hue. OTP password!').map(({ canonical }) => canonical),
    ['money', 'cut', 'hue', 'otp', 'password']);
  const result = classify('meray debit card sy double debit hua aur mujhe refund chahiye', model);
  assert.equal(result.intent, 'billing_refund');
  assert.ok(result.evidence.some(({ word }) => word === 'refund'));
  assert.ok(result.scores[0].score > result.scores[1].score);
});

test('covers supported queues and routes human requests to live support', () => {
  const examples = [
    ['password reset ka link expire ho gaya aur login nahi hota', 'account_access'],
    ['courier status delivered hai magar parcel nahi mila', 'delivery_status'],
    ['meri monthly membership band karo aur plan renew mat karna', 'cancellation'],
    ['mujhe real person se baat karni hai bot nahi', 'human_handoff'],
  ];
  for (const [message, intent] of examples) assert.equal(classify(message, model).intent, intent, message);
  assert.equal(classify(examples[3][0], model).reason, 'human_requested');
});

test('abstains on competing queues, short inputs, and untrained scripts', () => {
  const mixed = classify('parcel late hai aur mera login password bhi reset karna hai', model);
  assert.equal(mixed.intent, 'review');
  assert.equal(mixed.reason, 'multiple_intents');
  assert.equal(classify('hi', model).reason, 'too_short');
  assert.equal(classify('پاس ورڈ ری سیٹ کرنا ہے', model).reason, 'unsupported_script');
  assert.throws(() => classify(' ', model), /Enter at least one/);
});

test('the committed benchmark is reproducible and uses disjoint normalized texts', () => {
  const fingerprints = [...training, ...development, ...holdout].map(({ message }) =>
    tokens(message).map(({ canonical }) => canonical).join(' ') || message.normalize('NFKC').toLowerCase().trim());
  assert.equal(new Set(fingerprints).size, fingerprints.length);
  assert.deepEqual(evaluate(development, model), saved.development);
  assert.deepEqual(evaluate(holdout, model), saved.holdout);
  assert.equal(saved.holdout.correct + saved.holdout.wrongRoutes, saved.holdout.routed);
});

test('CSV parsing preserves commas, double quotes, multiline text, optional IDs, and BOM', () => {
  assert.deepEqual(parseCsv('\uFEFFid,message\r\n1,"hello, ""A""\r\nagain"\r\n'), [{ id: '1', message: 'hello, "A"\nagain' }]);
  assert.deepEqual(parseCsv('message\nwelcome'), [{ id: '1', message: 'welcome' }]);
  assert.throws(() => parseCsv('notes\nTest'), /message column/);
  assert.throws(() => parseCsv('message\n"not closed'), /never closed/);
  assert.throws(() => parseCsv('id,message\n1'), /wrong number/);
  assert.throws(() => parseCsv('id,message\n1,"broken"x'), /Unexpected character/);
});

test('CSV export quotes source rows and neutralizes spreadsheet formulas', () => {
  const rows = [{ id: '=1+1', message: '+card payment duplicate amount', result: classify('card payment duplicate amount', model) }];
  const exported = exportCsv(rows);
  assert.ok(exported.includes('"\'=1+1"'));
  assert.ok(exported.includes('"\'+card payment duplicate amount"'));
  assert.equal(parseCsv(exported)[0].id, "'=1+1");
});

test('the one-file page embeds model, styles and a no-network policy', () => {
  assert.match(page, /Content-Security-Policy[^>]+default-src 'none'/);
  assert.match(page, /const embedded = \{"model":/);
  assert.match(page, /<style>[\s\S]+?<\/style>/);
  assert.doesNotMatch(page, /<script[^>]+src=|<link[^>]+rel="stylesheet"|fetch\s*\(|new XMLHttpRequest|new WebSocket/);
  const script = page.match(/<script>([\s\S]+)<\/script>/)[1];
  assert.doesNotThrow(() => new Function(script));
});
