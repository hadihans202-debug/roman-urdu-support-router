export const routes = {
  billing_refund: { label: 'Billing & refunds', queue: 'Billing support' },
  account_access: { label: 'Account access', queue: 'Account recovery' },
  delivery_status: { label: 'Delivery status', queue: 'Delivery support' },
  cancellation: { label: 'Cancellation', queue: 'Orders & retention' },
  human_handoff: { label: 'Human handoff', queue: 'Live support' },
  review: { label: 'Needs review', queue: 'Manual triage' },
};
const intents = Object.keys(routes).filter((intent) => intent !== 'review');
const stop = new Set(('i me my mujhe muje mera meri mere mein main in ka ki ke se sy ko ne par per aur and or is are it ' +
  'ayen ap aap ye yeh wo woh ho hui hua hota hai han chahiye tha thi bhi ab tak kar kardo karo karna kar do ' +
  'de dein kr dain nahi nhi nahin mat please kind kindly you the a an at an an can could to from for by ' +
  'this that those these about how when where which why what on off with without direct').split(' '));
const aliases = Object.entries({
  money: 'paisa paisay paise paisea paison paysy pesay paisei raqam amount money',
  cut: 'kat kata kaat cut deduct deducted deducted debit debited',
  arrive: 'pohncha pahuncha pohnchi pahunche pahunchay pohancha pohnchay pahucha pahuche pohancha pahunche reach',
  return: 'wapas wapis waps wapasii wapsi refund refunds refunding',
  password: 'pasword psword passwrord paswrd paswrd password passwords',
  delivered: 'deliever delivered delivred',
  cancel: 'cancelled canceled cancel cancellation mansookh mansukh rukwana rukwa',
  shipment: 'parcel package shipment consignment shipment parcel pakkage',
  human: 'insan insaan human banda bande person operator representative',
}).reduce((mapping, [normalized, forms]) => {
  for (const form of forms.split(' ')) mapping.set(form, normalized);
  return mapping;
}, new Map());
const splitPattern = /\b(?:aur|and|plus)\b|[;&]/i;
const fold = (text) => text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '');
const fixedPhrase = (text) => fold(text).replace(/\blog[\s-]+in\b/g, 'login')
  .replace(/\bsign[\s-]+in\b/g, 'signin').replace(/\bot\s+(?:pee|p)\b/g, 'otp')
  .replace(/\bauto\s*renew/g, 'renew').replace(/\bdo\s+baar?\b/g, 'duplicate');
export function tokens(text) {
  return (fixedPhrase(text).match(/[a-z][a-z0-9]+/g) ?? []).flatMap((word) => {
    const compact = word.replace(/([a-z])\1{2,}/g, '$1$1');
    const canonical = aliases.get(compact) ?? compact;
    return stop.has(canonical) ? [] : [{ word, canonical }];
  });
}
function grams(word) {
  const marked = '^' + word + '$';
  const pieces = [];
  for (let n = 3; n <= 4; n++) {
    for (let index = 0; index <= marked.length - n; index++) pieces.push('c:' + marked.slice(index, index + n));
  }
  return pieces;
}
function features(words) {
  const result = new Map();
  const add = (key, weight) => result.set(key, Math.max(weight, result.get(key) ?? 0));
  words.forEach(({ canonical }, index) => {
    add('w:' + canonical, 2.8);
    if (index) add('p:' + words[index - 1].canonical + '/' + canonical, .8);
    for (const gram of grams(canonical)) add(gram, .65);
  });
  return result;
}
function magnitude(vector) {
  return Math.hypot(...vector.values());
}
function vectorize(words, idf) {
  const vector = new Map();
  for (const [key, weight] of features(words)) {
    if (Object.hasOwn(idf, key)) vector.set(key, weight * idf[key]);
  }
  const len = magnitude(vector);
  return len ? new Map([...vector].map(([key, value]) => [key, value / len])) : vector;
}
function slim(value) {
  return Number(value.toFixed(6));
}
export function train(rows) {
  const docFrequency = new Map();
  const classFrequency = new Map();
  const examples = rows.map(({ intent, message }) => {
    if (!intents.includes(intent) || typeof message !== 'string' || !message.trim()) throw new Error('Invalid training row');
    const words = tokens(message);
    if (!words.length) throw new Error('Training row has no usable text');
    for (const key of features(words).keys()) docFrequency.set(key, (docFrequency.get(key) ?? 0) + 1);
    classFrequency.set(intent, (classFrequency.get(intent) ?? 0) + 1);
    return { intent, words };
  });
  if (!intents.every((name) => classFrequency.has(name))) throw new Error('Each route requires training examples');

  const idf = Object.fromEntries([...docFrequency].filter(([key, count]) => count >= (key.startsWith('w:') ? 1 : 2))
    .sort(([left], [right]) => left.localeCompare(right)).map(([key, count]) =>
      [key, slim(1 + Math.log((rows.length + 1) / (count + 1)))]));
  const centroids = Object.fromEntries(intents.map((intent) => [intent, new Map()]));
  for (const { intent, words } of examples) {
    const centroid = centroids[intent];
    for (const [key, value] of vectorize(words, idf)) centroid.set(key, (centroid.get(key) ?? 0) + value);
  }
  const weights = Object.fromEntries(intents.map((intent) => {
    const values = centroids[intent];
    const length = magnitude(values);
    return [intent, Object.fromEntries([...values].map(([key, value]) => [key, slim(value / length)]))];
  }));
  return { idf, weights, trainingRows: rows.length, thresholds: { similarity: .26, margin: .066 } };
}
function rank(message, model) {
  const words = tokens(message);
  const vector = vectorize(words, model.idf);
  const scores = intents.map((intent) => ({
    intent,
    score: [...vector].reduce((sum, [key, value]) => sum + value * (model.weights[intent][key] ?? 0), 0),
  })).sort((a, b) => b.score - a.score);
  const top = scores[0];
  const next = scores[1];
  const evidence = [...new Map(words.map(({ word, canonical }) => {
    const keys = ['w:' + canonical, ...grams(canonical)];
    const delta = keys.reduce((sum, key) => sum + (vector.get(key) ?? 0) *
      ((model.weights[top.intent][key] ?? 0) - (model.weights[next.intent][key] ?? 0)), 0);
    return [canonical, { word, identity: canonical, score: delta }];
  })).values()].filter((entry) => entry.score > .005).sort((a, b) => b.score - a.score).slice(0, 5);
  const exact = words.filter(({ canonical }) => Object.hasOwn(model.idf, 'w:' + canonical)).length;
  return { scores, top, margin: top.score - next.score, words, evidence, exact };
}
export function classify(message, model) {
  if (typeof message !== 'string' || !message.trim()) throw new Error('Enter at least one message.');
  if (message.length > 1500) throw new Error('Use 1,500 characters or fewer per message.');
  const base = rank(message, model);
  const result = {
    intent: base.top.intent, score: base.top.score, margin: base.margin,
    evidence: base.evidence, scores: base.scores,
  };
  const review = (reason) => ({ ...result, intent: 'review', reason, suggestedIntent: base.top.score > .1 ? base.top.intent : null });
  const letters = message.match(/\p{L}/gu) ?? [];
  const nonLatin = letters.filter((letter) => !/\p{Script=Latin}/u.test(letter)).length;
  if (letters.length && nonLatin / letters.length > .45) return review('unsupported_script');
  if (base.words.length < 2) return review('too_short');

  const competing = new Set(message.split(splitPattern).flatMap((fragment) => {
    const item = rank(fragment, model);
    return item.words.length >= 2 && item.exact >= 2 && item.top.score >= .28 && item.margin >= .08 ? [item.top.intent] : [];
  }));
  if (competing.size > 1) return review('multiple_intents');
  if (base.exact < 2 || base.top.score < model.thresholds.similarity) return review('weak_match');
  if (base.margin < model.thresholds.margin) return review('close_match');
  return { ...result, reason: base.top.intent === 'human_handoff' ? 'human_requested' : 'matched' };
}

export function evaluate(rows, model) {
  const labels = [...intents, 'review'];
  const matrix = Object.fromEntries(labels.map((expected) => [expected, Object.fromEntries(labels.map((actual) => [actual, 0]))]));
  let routed = 0;
  let correct = 0;
  let manual = 0;
  for (const { message, intent } of rows) {
    if (!Object.hasOwn(matrix, intent)) throw new Error('Unknown reference label ' + intent);
    const predicted = classify(message, model).intent;
    matrix[intent][predicted]++;
    if (predicted !== 'review') {
      routed++;
      if (predicted === intent) correct++;
    } else if (intent === 'review') manual++;
  }
  const correctAll = labels.reduce((sum, label) => sum + matrix[label][label], 0);
  const expectedManual = Object.values(matrix.review).reduce((sum, value) => sum + value, 0);
  return {
    rows: rows.length, routed, correct, wrongRoutes: routed - correct, manual, expectedManual, correctAll, matrix,
    classifiedAccuracy: routed ? correct / routed : null,
    routingCoverage: rows.length ? routed / rows.length : null,
    macroF1: labels.reduce((sum, label) => {
      const tp = matrix[label][label];
      const actual = labels.reduce((total, expected) => total + matrix[expected][label], 0);
      const expected = Object.values(matrix[label]).reduce((total, count) => total + count, 0);
      return sum + (actual + expected ? 2 * tp / (actual + expected) : 0);
    }, 0) / labels.length,
  };
}
