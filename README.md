# Roman Urdu Support Router

A local triage tool for Roman Urdu and English customer support messages. It assigns messages to billing and refunds, account recovery, delivery support, cancellations, or live support. Ambiguous or unsupported messages go to manual review.

## Start here

**[Download the standalone HTML](https://github.com/hadihans202-debug/roman-urdu-support-router/releases/latest/download/Roman-Urdu-Support-Router.html)** and open it in Chrome, Edge, or Firefox. The same file lives at [index.html](index.html) in this repository. You can disconnect from the internet before opening it. The classifier, interface, examples, and evaluation are inside that one file. No server, runtime installation, account, or API key is required.

- In **Single message**, enter a support message or select one of the examples. The result shows the destination queue, the leading text evidence, and match scores across all five queues.
- In **Batch CSV**, choose a UTF-8 file with `message` and optional `id` columns, paste the content, or use the demo messages. Export the decisions with the input, route, reason, and match scores. The tool supports up to 500 rows per run and escapes cells that look like spreadsheet formulas.
- In **Model evidence**, inspect the held-out confusion matrix and threshold rules.

The page reads the selected file into browser memory. It does not persist input or send it over the network. Exported CSVs contain the original messages and should be kept with the same access restrictions as the original file.

![Single-message refund routing and score evidence](preview.png)

## How decisions work

The model is a normalized intent centroid over weighted word tokens, adjacent terms, and character 3- and 4-grams. A compact normalization dictionary handles common Roman Urdu spelling variants. The app checks cosine similarity, the gap to the second queue, recognized vocabulary, and competing intent signals in separate clauses. Short input, unfamiliar script and insufficient evidence do not clear the routing gate. Each displayed word contributed positively to the leading route relative to its closest alternative.

A request to speak to a person has a dedicated queue. This is distinct from manual review, where the classifier abstains because it has too little evidence to choose.

## Reproduce the measured results

```sh
npm run build
npm test
```

The source build uses Node.js 22 or newer and no runtime dependencies. `npm run build` creates `index.html` and `evaluation.json`. Reviewers only need the HTML file.

120 handwritten synthetic tickets train the model. A separate 33-message development split selects thresholds using an illustrative cost of four units for an incorrect route and one for sending a known intent to review. The 52-example holdout is evaluated after that selection. Split checks reject repeated normalized examples. The included [evaluation](evaluation.json) reports every expected/predicted queue count.

| Held-out result | Value |
| --- | ---: |
| Auto-routed | 29 of 52 |
| Correct among auto-routed | 28 of 29 |
| Expected review cases sent to review | 11 of 12 |
| Correct route or review decision | 39 of 52 |

These are small synthetic splits. The held-out set still contains one incorrect auto-route and 12 known-intent cases sent to review. Match scores are similarities, not calibrated probabilities. Verify routing behavior on authorized, representative support traffic before using a queue decision in production. This version supports Latin-script Roman Urdu and English. Urdu-script messages go to a reviewer.

### Files

- `data/` includes the training, development, and held-out JSONL splits.
- `src/model.mjs` contains normalization, training, routing, and evaluation.
- `src/csv.mjs` handles batch input and spreadsheet-safe export.
- `src/page.html`, `src/theme.css`, and `src/app.mjs` are the portable browser interface source.
- `scripts/build.mjs` creates the one-file browser release.
