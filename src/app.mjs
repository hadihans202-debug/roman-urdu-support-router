const { model, measurement } = embedded;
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
let results = [];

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

function download(name, value) {
  const url = URL.createObjectURL(new Blob([value], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.download = name;
  link.href = url;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function routeBatch(event) {
  event?.preventDefault();
  showError('batch-error', '');
  byId('batch-results').hidden = true;
  results = [];
  try {
    const selected = file.files[0];
    if (selected?.size > 1024 * 1024) throw new Error('Use a CSV no larger than 1 MiB.');
    const input = selected ? await selected.text() : batchInput.value;
    results = parseCsv(input).map((entry) => ({ ...entry, result: classify(entry.message, model) }));
    const reviewed = results.filter(({ result }) => result.intent === 'review').length;
    byId('batch-count').textContent = results.length + ' messages · ' + (results.length - reviewed) + ' routed · ' + reviewed + ' need review';
    byId('batch-rows').replaceChildren(...results.map(({ id, message, result }) => {
      const row = document.createElement('tr');
      row.append(textNode('td', id), textNode('td', message, 'message-cell'),
        textNode('td', routes[result.intent].queue, result.intent === 'review' ? 'route-review' : ''), textNode('td', formatScore(result.score)));
      return row;
    }));
    byId('batch-results').hidden = false;
  } catch (error) {
    showError('batch-error', error.message);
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
byId('batch-form').addEventListener('submit', routeBatch);
byId('use-sample').addEventListener('click', () => { file.value = ''; batchInput.value = sampleCsv; void routeBatch(); });
byId('download-sample').addEventListener('click', () => download('roman-urdu-sample.csv', sampleCsv));
byId('download-results').addEventListener('click', () => { if (results.length) download('routed-messages.csv', exportCsv(results)); });
byId('message-count').textContent = messageInput.value.length + ' / 1,500';
displayMetrics();
routeSingle();
