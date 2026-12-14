import { routes } from './model.mjs';
import { reviewStatus } from './review.mjs';

const MAX_ROWS = 500;
const MAX_BYTES = 1024 * 1024;

export function parseCsv(raw) {
  if (typeof raw !== 'string' || new TextEncoder().encode(raw).length > MAX_BYTES)
    throw new Error('Use a UTF-8 CSV no larger than 1 MiB.');
  const text = raw.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', quoted = false, closed = false;
  const pushField = () => { row.push(field); field = ''; closed = false; };
  const pushRow = () => {
    pushField();
    if (row.some((entry) => entry.trim())) rows.push(row);
    row = [];
    if (rows.length > MAX_ROWS + 1) throw new Error('Use up to ' + MAX_ROWS + ' data rows.');
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') { field += '"'; index++; } else { quoted = false; closed = true; }
      } else if (char === '\r') {
        if (text[index + 1] === '\n') index++;
        field += '\n';
      } else field += char;
    } else if (char === ',') pushField();
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      pushRow();
    } else if (char === '"' && !field && !closed) quoted = true;
    else if (char === '"' || closed) throw new Error('Unexpected character after a quoted CSV field.');
    else field += char;
  }
  if (quoted) throw new Error('A quoted CSV field was never closed.');
  if (field || row.length || closed) pushRow();
  const [header = [], ...data] = rows;
  const headers = header.map((value) => value.toLowerCase().trim());
  if (headers.length !== new Set(headers).size || !headers.includes('message')) {
    throw new Error('CSV requires a single message column and optionally an id column.');
  }
  if (!data.length) throw new Error('CSV has no message rows.');
  return data.map((cells, index) => {
    if (cells.length !== header.length) throw new Error('Data row ' + (index + 1) + ' has the wrong number of columns.');
    const message = cells[headers.indexOf('message')].trim();
    if (!message || message.length > 1500) throw new Error('Data row ' + (index + 1) + ' has an empty message or exceeds 1,500 characters.');
    return { id: (cells[headers.indexOf('id')] ?? '').trim() || String(index + 1), message };
  });
}

function spreadsheetCell(value) {
  const raw = String(value ?? '');
  const safe = /^[\u0000-\u0020]*[=+@-]|^[\t\r\n]/.test(raw) ? "'" + raw : raw;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function exportCsv(rows) {
  const header = ['id', 'message', 'route', 'queue', 'reason', 'best_match', 'match_score', 'score_gap',
    'review_status', 'final_route', 'final_queue', 'review_note', 'reviewed_at'];
  const results = rows.map((row) => {
    const { id, message, result, review } = row;
    return [
      id, message, result.intent, routes[result.intent].queue, result.reason,
      result.suggestedIntent ?? (result.intent === 'review' ? '' : result.intent),
      result.score.toFixed(4), result.margin.toFixed(4), reviewStatus(row),
      review?.finalRoute ?? '', review ? routes[review.finalRoute].queue : '', review?.note ?? '', review?.reviewedAt ?? '',
    ];
  });
  return [header, ...results].map((cells) => cells.map(spreadsheetCell).join(',')).join('\r\n') + '\r\n';
}
