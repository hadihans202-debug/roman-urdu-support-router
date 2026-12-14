import { classify, routes } from './model.mjs';

const workspaceSchema = 'roman-urdu-review-workspace/v1';
const labelSchema = 'roman-urdu-reviewed-label/v1';
const maxWorkspaceBytes = 8 * 1024 * 1024;
const validLabel = (intent) => typeof intent === 'string' && Object.hasOwn(routes, intent);
const reviewStatuses = ['pending', 'confirmed', 'corrected'];

export function buildReviewQueue(entries, model) {
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 500) {
    throw new Error('Load between 1 and 500 messages.');
  }
  return entries.map((entry, index) => {
    if (typeof entry?.id !== 'string' || typeof entry.message !== 'string') {
      throw new Error('Review workspace contains an invalid message row.');
    }
    return {
      key: index + 1, id: entry.id, message: entry.message,
      result: classify(entry.message, model), review: null,
    };
  });
}

export function reviewStatus(row) {
  if (!row.review) return 'pending';
  return row.review.finalRoute === row.result.intent ? 'confirmed' : 'corrected';
}

export function saveReview(row, { finalRoute, note, reviewedAt = new Date().toISOString() }) {
  if (!validLabel(finalRoute)) throw new Error('Select a valid final queue.');
  if (typeof note !== 'string' || note.trim().length > 400) throw new Error('Use 400 characters or fewer for review notes.');
  const trimmed = note.trim();
  if (finalRoute !== row.result.intent && !trimmed) {
    throw new Error('Explain why you are changing the model route.');
  }
  const time = Date.parse(reviewedAt);
  if (typeof reviewedAt !== 'string' || !Number.isFinite(time) || new Date(time).toISOString() !== reviewedAt) {
    throw new Error('Review timestamp is invalid.');
  }
  return { ...row, review: { finalRoute, note: trimmed, reviewedAt } };
}

export function clearReview(row) {
  return { ...row, review: null };
}

export function queueSummary(rows) {
  const summary = { total: rows.length, modelAbstained: 0, pending: 0, confirmed: 0, corrected: 0, finalizedToReview: 0, reviewed: 0 };
  for (const row of rows) {
    const status = reviewStatus(row);
    summary[status]++;
    if (row.result.intent === 'review') summary.modelAbstained++;
    if (row.review?.finalRoute === 'review') summary.finalizedToReview++;
  }
  summary.reviewed = summary.confirmed + summary.corrected;
  return summary;
}

export function filterReviewQueue(rows, filter = 'all', query = '') {
  const search = query.toLowerCase().trim();
  return rows.filter((row) => {
    if (filter === 'model_review' && row.result.intent !== 'review') return false;
    if (reviewStatuses.includes(filter) && reviewStatus(row) !== filter) return false;
    return !search || [row.id, row.message].some((value) => value.toLowerCase().includes(search));
  });
}

export function nextReviewKey(rows, key, filter = 'all', query = '') {
  const index = rows.findIndex((row) => row.key === key);
  const candidates = [...rows.slice(index + 1), ...rows.slice(0, Math.max(index, 0))];
  return filterReviewQueue(candidates, filter, query).find((row) => !row.review)?.key ?? null;
}

export function serializeWorkspace(rows, modelId) {
  return JSON.stringify({
    schema: workspaceSchema, modelId,
    rows: rows.map(({ id, message, result, review }) => ({
      id, message, originalRoute: result.intent, originalReason: result.reason, review,
    })),
  }, null, 2) + '\n';
}

export function openWorkspace(raw, model, modelId) {
  if (typeof raw !== 'string' || new TextEncoder().encode(raw).length > maxWorkspaceBytes) {
    throw new Error('Use a JSON workspace no larger than 8 MiB.');
  }
  let snapshot;
  try {
    snapshot = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('This file is not valid workspace JSON.');
  }
  if (snapshot?.schema !== workspaceSchema) {
    throw new Error('This is not a Router review workspace.');
  }
  if (snapshot.modelId !== modelId) {
    throw new Error('This workspace was saved with a different model. Open it in the original Router version.');
  }
  return buildReviewQueue(snapshot.rows, model).map((row, index) => {
    const saved = snapshot.rows[index];
    if (saved.originalRoute !== row.result.intent || saved.originalReason !== row.result.reason) {
      throw new Error('Saved model decision no longer matches row ' + row.key + '.');
    }
    if (saved.review === null) return row;
    if (typeof saved.review?.reviewedAt !== 'string') {
      throw new Error('Saved review is incomplete on row ' + row.key + '.');
    }
    try {
      return saveReview(row, saved.review);
    } catch (error) {
      throw new Error('Invalid review on row ' + row.key + ': ' + error.message);
    }
  });
}

export function exportReviewedLabels(rows, modelId) {
  const labeled = rows.filter((row) => row.review).map((row) => JSON.stringify({
    schema: labelSchema, modelId, id: row.id, row: row.key, message: row.message,
    intent: row.review.finalRoute, originalIntent: row.result.intent,
    reviewStatus: reviewStatus(row), reviewedAt: row.review.reviewedAt,
  }));
  return labeled.length ? labeled.join('\n') + '\n' : '';
}
