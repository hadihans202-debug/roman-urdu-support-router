const { model, modelId, measurement } = embedded;
const byId = (id) => document.getElementById(id);
const textNode = (tag, value, className) => {
  const element = document.createElement(tag);
  element.textContent = value;
  if (className) element.className = className;
  return element;
};
const formatScore = (value) => value.toFixed(2);
const explanations = {
  matched: 'The strongest queue match cleared the routing threshold and was sufficiently ahead of the next match.',
  human_requested: 'The message asks for a person. Send it to live support.',
  unsupported_script: 'This model is trained on Latin script. Send the message to a reviewer who can read the original script.',
  too_short: 'There is too little usable text to pick a queue.',
  weak_match: 'The message has too little evidence for a supported queue.',
  close_match: 'The top two queues are too close to route safely.',
  multiple_intents: 'Different parts of the message point to different queues.',
};
const quick = [
  ['Refund', 'meray debit card sy double debit hua aur mujhe refund chahiye'],
  ['Login', 'password reset ka link expire ho gaya aur login nahi hota'],
  ['Parcel', 'courier status delivered hai magar parcel nahi mila'],
  ['Cancel', 'meri monthly membership band karo aur plan renew mat karna'],
  ['Human support', 'mujhe real person se baat karni hai bot nahi'],
  ['Mixed request', 'parcel late hai aur mera login password bhi reset karna hai'],
];
const sampleCsv = 'id,message\r\n' + quick.map(([, message], index) => 'RU-' + (1201 + index) + ',"' + message + '"').join('\r\n') +
  '\r\nRU-1207,"thanks, got it"\r\n';
const messageInput = byId('message');
const batchInput = byId('batch-input');
const file = byId('csv-file');
const workspaceFile = byId('workspace-file');
const filter = byId('review-filter');
const search = byId('queue-search');
const finalRoute = byId('final-route');
const reviewNote = byId('review-note');
let results = [];
let activeReviewKey = null;
let unsavedReviews = false;
let loadSequence = 0;
let previousDecision = null;

function nextPending() {
  return nextReviewKey(results, activeReviewKey, filter.value, search.value);
}

function setView(view) {
  for (const pane of document.querySelectorAll('.view')) pane.hidden = pane.id !== view;
  for (const button of document.querySelectorAll('[data-view]')) button.setAttribute('aria-pressed', String(button.dataset.view === view));
}

function showError(id, error) {
  byId(id).hidden = !error;
  byId(id).textContent = error ?? '';
}

function routeSingle() {
  showError('single-error', '');
  try {
    const result = classify(messageInput.value, model);
    const reviewing = result.intent === 'review';
    byId('decision').classList.toggle('is-review', reviewing);
    byId('result-status').textContent = reviewing ? 'Needs review' : 'Routed';
    byId('decision-title').textContent = routes[result.intent].queue;
    const suggestion = reviewing && result.suggestedIntent ? ' Leading match: ' + routes[result.suggestedIntent].label + '.' : '';
    byId('decision-note').textContent = explanations[result.reason] + suggestion;
    byId('signals').replaceChildren(...(result.evidence.length
      ? result.evidence.map(({ word }) => textNode('span', word, 'match-term'))
      : [textNode('span', 'No strong queue evidence', 'small muted')]));
    byId('scores').replaceChildren(...result.scores.map(({ intent, score }) => {
      const row = textNode('div', '', 'score-row');
      const bar = document.createElement('progress');
      bar.max = 1;
      bar.value = score;
      bar.setAttribute('aria-label', routes[intent].label + ' score');
      row.append(textNode('span', routes[intent].label), bar, textNode('strong', formatScore(score)));
      return row;
    }));
  } catch (error) {
    showError('single-error', error.message);
  }
}

function download(name, value, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([value], { type: type + ';charset=utf-8' }));
  const link = document.createElement('a');
  link.download = name;
  link.href = url;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function activeReview() {
  return results.find((row) => row.key === activeReviewKey);
}

function drawQueue() {
  const summary = queueSummary(results);
  const visible = filterReviewQueue(results, filter.value, search.value);
  const pending = visible.filter(row => !row.review).length;
  const active = activeReview();
  byId('review-position').textContent = (active ? active.id + ' · Row ' + active.key + ' · ' : '') +
    pending + ' pending in this view' + (active && !visible.includes(active) ? ' · Selected row outside filter' : '');
  byId('undo-review').hidden = !previousDecision;
  if (previousDecision) byId('undo-review').textContent = 'Undo change to row ' + previousDecision.key;
  byId('next-review').disabled = nextPending() === null;
  byId('batch-stats').replaceChildren(...[
    [summary.total, 'Messages'], [summary.modelAbstained, 'Model abstentions'],
    [summary.reviewed, 'Human-reviewed'], [summary.corrected, 'Queue changes'],
  ].map(([value, label]) => {
    const stat = textNode('div', '', 'stat');
    stat.append(textNode('strong', String(value)), textNode('span', label));
    return stat;
  }));
  byId('batch-count').textContent = visible.length + ' of ' + summary.total + ' shown · ' + summary.pending + ' pending · ' + summary.finalizedToReview + ' confirmed for manual triage';
  byId('download-labels').disabled = !summary.reviewed;
  const tableRows = visible.map((row) => {
    const tr = document.createElement('tr');
    const info = textNode('td', '', 'queue-info');
    const button = textNode('button', '', 'queue-link');
    button.type = 'button';
    if (row.key === activeReviewKey) button.setAttribute('aria-current', 'true');
    button.append(textNode('span', row.id, 'queue-id'), textNode('span', row.message, 'queue-message'));
    button.addEventListener('click', () => selectReview(row.key, true));
    info.append(button);
    const original = textNode('td', routes[row.result.intent].queue, row.result.intent === 'review' ? 'route-review' : '');
    const finalized = textNode('td', '', 'queue-final');
    const status = reviewStatus(row);
    if (row.review) finalized.append(textNode('span', routes[row.review.finalRoute].queue));
    finalized.append(textNode('span', {pending:'Pending', confirmed:'Confirmed', corrected:'Corrected'}[status], 'queue-tag ' + status));
    tr.append(info, original, finalized);
    return tr;
  });
  if (!tableRows.length) {
    const row = document.createElement('tr');
    const cell = textNode('td', 'No messages match these filters.', 'muted');
    cell.colSpan = 3;
    row.append(cell);
    tableRows.push(row);
  }
  byId('batch-rows').replaceChildren(...tableRows);
}

function drawReview(feedback = '') {
  const item = activeReview();
  byId('review-active').hidden = !item;
  byId('review-empty').hidden = Boolean(item);
  showError('review-error', '');
  if (!item) return;
  byId('review-message').textContent = item.message;
  byId('original-route').textContent = routes[item.result.intent].queue + ' · ' + formatScore(item.result.score);
  byId('original-reason').textContent = explanations[item.result.reason];
  byId('original-evidence').textContent = item.result.evidence.map(({ word }) => word).join(', ') || 'No strong queue evidence';
  finalRoute.value = item.review?.finalRoute ?? '';
  reviewNote.value = item.review?.note ?? '';
  byId('clear-decision').hidden = !item.review;
  byId('review-feedback').textContent = feedback;
}

function selectReview(key, focus = false, feedback = '') {
  activeReviewKey = key;
  drawQueue();
  drawReview(feedback);
  if (focus) finalRoute.focus();
}

function replaceBatch(rows) {
  if (unsavedReviews && !window.confirm('Replace this batch and discard the unsaved human decisions?')) return;
  results = rows;
  previousDecision = null;
  unsavedReviews = false;
  search.value = '';
  filter.value = 'all';
  byId('batch-results').hidden = false;
  byId('batch-import').open = false;
  const priority = results.find((row) => !row.review && row.result.intent === 'review');
  selectReview(priority?.key ?? results.find((row) => !row.review)?.key ?? results[0]?.key);
}

function updateDecision(updated, feedback, advance = false) {
  previousDecision = activeReview();
  results = results.map((row) => row.key === updated.key ? updated : row);
  unsavedReviews = true;
  if (advance) {
    const next = nextPending();
    if (next !== null) {
      selectReview(next, true, feedback);
      byId('batch-rows').querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', container: 'nearest' });
      return;
    }
    feedback += ' No pending messages remain in this view.';
  }
  drawQueue();
  drawReview(feedback);
}

async function routeBatch(event, sample = null) {
  event?.preventDefault();
  const request = ++loadSequence;
  showError('batch-error', '');
  try {
    const selected = sample === null ? file.files[0] : null;
    if (selected?.size > 1024 * 1024) throw new Error('Use a CSV no larger than 1 MiB.');
    const input = sample ?? (selected ? await selected.text() : batchInput.value);
    if (request !== loadSequence) return;
    replaceBatch(buildReviewQueue(parseCsv(input), model));
  } catch (error) {
    if (request === loadSequence) showError('batch-error', error.message);
  }
}

async function restoreWorkspace() {
  const selected = workspaceFile.files[0];
  if (!selected) return;
  const request = ++loadSequence;
  workspaceFile.value = '';
  showError('batch-error', '');
  try {
    if (selected.size > 8 * 1024 * 1024) throw new Error('Use a JSON workspace no larger than 8 MiB.');
    const raw = await selected.text();
    if (request !== loadSequence) return;
    replaceBatch(openWorkspace(raw, model, modelId));
  } catch (error) {
    if (request === loadSequence) showError('batch-error', error.message);
  }
}

function displayMetrics() {
  const { holdout, trainingRows, development } = measurement;
  const values = [
    [String(trainingRows), 'Training messages'],
    [String(holdout.rows), 'Held-out messages'],
    [holdout.correct + '/' + holdout.routed, 'Correct routed decisions'],
    [holdout.manual + '/' + holdout.expectedManual, 'Expected reviews flagged'],
  ];
  byId('stats').replaceChildren(...values.map(([number, label]) => {
    const tile = textNode('div', '', 'stat');
    tile.append(textNode('strong', number), textNode('span', label));
    return tile;
  }));
  const labels = Object.keys(routes);
  const heading = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const name of ['Expected ↓ / Predicted →', ...labels.map((label) => routes[label].label)]) {
    const cell = textNode('th', name);
    cell.scope = 'col';
    headRow.append(cell);
  }
  heading.append(headRow);
  const body = document.createElement('tbody');
  for (const expected of labels) {
    const row = document.createElement('tr');
    const header = textNode('th', routes[expected].label);
    header.scope = 'row';
    row.append(header, ...labels.map((actual) => textNode('td', String(holdout.matrix[expected][actual]))));
    body.append(row);
  }
  byId('matrix').replaceChildren(heading, body);
  byId('rules').replaceChildren(...[
    'A route needs at least two recognized words.',
    'The leading similarity score must reach ' + model.thresholds.similarity.toFixed(2) +
      ', with a gap of at least ' + model.thresholds.margin.toFixed(3) + ' over its nearest alternative.',
    'Clear signals for different queues within one message trigger manual review.',
    'Thresholds were selected from ' + development.rows + ' development messages. The held-out set was evaluated afterward.',
  ].map((rule) => textNode('li', rule)));
}

for (const button of document.querySelectorAll('[data-view]')) button.addEventListener('click', () => setView(button.dataset.view));
for (const [label, value] of quick) {
  const example = textNode('button', label, 'chip');
  example.type = 'button';
  example.addEventListener('click', () => {
    messageInput.value = value;
    byId('message-count').textContent = value.length + ' / 1,500';
    routeSingle();
  });
  byId('examples').append(example);
}
messageInput.addEventListener('input', () => { byId('message-count').textContent = messageInput.value.length + ' / 1,500'; });
byId('single-form').addEventListener('submit', (event) => { event.preventDefault(); routeSingle(); });
byId('batch-form').addEventListener('submit', (event) => { void routeBatch(event); });
byId('use-sample').addEventListener('click', () => { void routeBatch(null, sampleCsv); });
workspaceFile.addEventListener('change', () => { void restoreWorkspace(); });
function refreshSelection() {
  const visible = filterReviewQueue(results, filter.value, search.value);
  if (visible.some(row => row.key === activeReviewKey)) drawQueue();
  else selectReview(visible[0]?.key ?? null);
}
filter.addEventListener('change', refreshSelection);
search.addEventListener('input', refreshSelection);
for (const [key, route] of Object.entries(routes)) {
  const option = textNode('option', route.queue);
  option.value = key;
  finalRoute.append(option);
}
byId('review-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const item = activeReview();
  if (!item) return;
  try {
    const updated = saveReview(item, { finalRoute: finalRoute.value, note: reviewNote.value });
    updateDecision(updated, 'Saved row ' + item.key + ' to ' + routes[updated.review.finalRoute].queue + '.',
      event.submitter === byId('save-next'));
  } catch (error) { showError('review-error', error.message); }
});
byId('clear-decision').addEventListener('click', () => {
  const item = activeReview();
  if (item) {
    updateDecision(clearReview(item), 'Final queue cleared. This message is pending.');
    finalRoute.focus();
  }
});
byId('undo-review').addEventListener('click', () => {
  if (!previousDecision) return;
  const restored = previousDecision;
  previousDecision = null;
  results = results.map(row => row.key === restored.key ? restored : row);
  unsavedReviews = true;
  if (!filterReviewQueue([restored], filter.value, search.value).length) {
    filter.value = 'all';
    search.value = '';
  }
  selectReview(restored.key, true, 'Restored row ' + restored.key + '.');
});
byId('next-review').addEventListener('click', () => {
  const next = nextPending();
  if (next !== null) selectReview(next, true);
});
byId('download-sample').addEventListener('click', () => download('roman-urdu-sample.csv', sampleCsv));
byId('download-results').addEventListener('click', () => { if (results.length) download('routed-messages.csv', exportCsv(results)); });
byId('download-workspace').addEventListener('click', () => {
  if (!results.length) return;
  download('router-review-workspace.json', serializeWorkspace(results, modelId), 'application/json');
  unsavedReviews = false;
});
byId('download-labels').addEventListener('click', () => {
  const labels = exportReviewedLabels(results, modelId);
  if (labels) download('reviewed-support-labels.jsonl', labels, 'application/x-ndjson');
});
byId('message-count').textContent = messageInput.value.length + ' / 1,500';
displayMetrics();
routeSingle();
