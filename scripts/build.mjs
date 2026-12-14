import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { train, evaluate, tokens } from '../src/model.mjs';

const here = new URL('../', import.meta.url);
const path = (name) => new URL(name, here);
const read = (name) => readFile(path(name), 'utf8');
function jsonl(input) {
  return input.trim().split(/\r?\n/).map((line) => JSON.parse(line));
}
const plainModule = (text) => text.replace(/^import[^\r\n]*\r?\n/gm, '').replace(/^export\s+/gm, '').trim();
const crossSplit = new Map();
function readSplits(splits) {
  for (const [name, rows] of Object.entries(splits)) {
    for (const { message } of rows) {
      const signature = tokens(message).map(({ canonical }) => canonical).join(' ') || message.normalize('NFKC').toLowerCase().trim();
      if (crossSplit.has(signature)) throw new Error('Duplicate normalized example in ' + name + ' and ' + crossSplit.get(signature) + ': ' + message);
      crossSplit.set(signature, name);
    }
  }
}

const training = jsonl(await read('data/train.jsonl'));
const development = jsonl(await read('data/development.jsonl'));
const holdout = jsonl(await read('data/holdout.jsonl'));
readSplits({ training, development, holdout });
const model = train(training);
const costs = { wrongRoute: 4, manualReviewForKnownIntent: 1 };
const grid = {
  similarity: [.2, .23, .26, .29, .32, .35],
  margin: [.035, .05, .065, .08, .10, .13],
};
let chosen;
for (const similarity of grid.similarity) {
  for (const margin of grid.margin) {
    const result = evaluate(development, { ...model, thresholds: { similarity, margin } });
    const missedKnown = Object.entries(result.matrix).reduce((sum, [label, row]) => sum + (label === 'review' ? 0 : row.review), 0);
    const cost = result.wrongRoutes * costs.wrongRoute + Math.max(0, missedKnown) * costs.manualReviewForKnownIntent;
    const trial = { similarity, margin, cost, correctAll: result.correctAll };
    if (!chosen || cost < chosen.cost || (cost === chosen.cost && result.correctAll > chosen.correctAll)) chosen = trial;
  }
}
model.thresholds = { similarity: chosen.similarity, margin: chosen.margin };
const developmentResult = evaluate(development, model);
const holdoutResult = evaluate(holdout, model);
const measurement = {
  provenance: 'Synthetic customer-support messages',
  trainingRows: training.length, development: developmentResult, holdout: holdoutResult,
  reviewPolicy: { ...model.thresholds, costs, developmentCost: chosen.cost },
};
const modelId = createHash('sha256').update(JSON.stringify(model)).digest('hex');
const modelBundle = JSON.stringify({ model, modelId, measurement }).replaceAll('<', '\\u003c');
const [template, css, classifier, reviews, codec, app] = await Promise.all([
  read('src/page.html'), read('src/theme.css'), read('src/model.mjs'), read('src/review.mjs'), read('src/csv.mjs'), read('src/app.mjs'),
]);
const html = template
  .replace('/* STYLE */', () => css.trim())
  .replace('/* BUNDLE */', () => 'const embedded = ' + modelBundle + ';\n\n' + plainModule(classifier) + '\n\n' + plainModule(reviews) + '\n\n' + plainModule(codec) + '\n\n' + app.trim());
await writeFile(path('index.html'), html);
await writeFile(path('evaluation.json'), JSON.stringify(measurement, null, 2) + '\n');
console.log(JSON.stringify({
  training: training.length, development: development.length, holdout: holdout.length,
  thresholds: model.thresholds, developmentCorrect: developmentResult.correctAll, holdoutCorrect: holdoutResult.correctAll,
  wrongRouted: holdoutResult.wrongRoutes,
}, null, 2));
