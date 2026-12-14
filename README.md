# Roman Urdu Support Router

A local triage tool for Roman Urdu and English customer support messages. It assigns messages to billing and refunds, account recovery, delivery support, cancellations, or live support. Ambiguous or unsupported messages go to manual review.

## Start here

**[Download the standalone HTML](https://github.com/hadihans202-debug/roman-urdu-support-router/releases/latest/download/Roman-Urdu-Support-Router.html)** and open it in Chrome, Edge, or Firefox. The same file lives at [index.html](index.html) in this repository. You can disconnect from the internet before opening it. The classifier, interface, examples, and evaluation are inside that one file. No server, runtime installation, account, or API key is required.

### Try a review in one minute

1. In **Single message**, choose **Refund**, then **Mixed request**. Compare the billing result with the request for manual review.
2. Open **Batch review** and select **Use demo messages**. Set **Show** to **Model requested review**. The selected message mentions both a late parcel and a login problem.
3. Choose **Delivery support**, enter “Handle the late parcel first” as the review note, then select **Save & next**. The next pending message in this view opens. **Undo change to row 6** restores the original decision and returns to that message.

### Bring your own messages

- In **Single message**, enter a support message. The result shows the destination queue, the leading text evidence, and match scores across all five queues.
- In **Batch review**, choose a UTF-8 CSV with `message` and optional `id` columns, paste the content, or use the demo messages. The tool supports up to 500 rows per run.
- In **Model evidence**, inspect the held-out confusion matrix and threshold rules.

The page reads the selected file into browser memory without making network requests. Close the tab to clear the session. Save a workspace before closing if you want to resume. Downloaded files contain original support messages and should be kept with the same access restrictions as the input.

![Single-message refund routing and score evidence](preview.png)

## Supervisor review

1. Load a batch and use **Model requested review** to focus on low-confidence, mixed, or unsupported messages. Use **Pending human review** to work through the entire queue. Search by message or ID to locate a case quickly.
2. Select a row. The original queue, model rationale, and matching words remain visible in the review panel. Choose a final queue and save it. A change from the model output requires a note. Use **Manual triage** as the final queue when no trained queue fits.
3. Filter **Corrected** to see route changes. The dashboard counts initial model abstentions separately from completed human reviews and changed queues.

**Save decision** keeps the current message open. **Save & next** and **Next pending** respect both the filter and search text, wrapping to the first pending match when needed. The panel shows the pending count for this view. **Undo** restores the latest save or clear, including the previous note and timestamp. It works once and resets when you load another batch or reopen a workspace.

![Supervisor review with the original route and saved human decision](review-preview.png)

The **audit CSV** preserves the original model fields and adds the human decision, note, and timestamp. Final queue fields remain empty for pending rows. Values that look like spreadsheet formulas are neutralized on export. The **workspace JSON** keeps messages, original routes, notes, and the model fingerprint so you can reopen the same batch without losing decisions or accepting silently changed model output. The **reviewed labels JSONL** contains only explicitly decided rows, with original and human labels, and excludes reviewer notes. Exporting labels does not retrain the model.

## How decisions work

The model is a normalized intent centroid over weighted word tokens, adjacent terms, and character 3- and 4-grams. A compact normalization dictionary handles common Roman Urdu spelling variants. The app checks cosine similarity, the gap to the second queue, recognized vocabulary, and competing intent signals in separate clauses. Short input, unfamiliar script and insufficient evidence do not clear the routing gate. Each displayed word contributed positively to the leading route relative to its closest alternative.

A request to speak to a person has a dedicated queue. This is distinct from manual review, where the classifier abstains because it has too little evidence to choose.

## Reproduce the measured results

```sh
npm run build
npm test
```

The source build uses Node.js 22 or newer and no runtime dependencies. `npm run build` creates `index.html` and `evaluation.json`. Reviewers only need the HTML file.

120 synthetic tickets train the model. A separate 33-message development split selects thresholds using an illustrative cost of four units for an incorrect route and one for sending a known intent to review. The 52-example holdout is evaluated after that selection. Split checks reject repeated normalized examples. The included [evaluation](evaluation.json) reports every expected/predicted queue count.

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
- `src/review.mjs` tracks explicit human decisions, filters the queue, and validates portable workspaces.
- `src/csv.mjs` handles batch input and spreadsheet-safe export.
- `src/page.html`, `src/theme.css`, and `src/app.mjs` are the portable browser interface source.
- `scripts/build.mjs` creates the one-file browser release.
