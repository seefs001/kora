# Chief of Staff Agent Rules

Keep reporting and relay prompt contracts single-sourced in `lib/state.js`. Do not inline duplicate reporting prose in `lib/server/*.js`.

| Rule | Enforced by |
| --- | --- |
| CoS system prompt and all relay prompts derive owner-reporting format from `COS_REPORTING_CONTRACT` / `buildAutoRelayReminderText` in `lib/state.js` (no hand-synced copies in `hooks.js`, `relay-events.js`, or `desk-lifecycle.js`). | `test/cos-contract-w4.test.js` (`W4: merged auto-relay boilerplate shrinks >= 60%`, `W4/TASK-176`) |
| Plain status syncs stay 1-2 short lines without routine check/file lists or repeated card items; decision/multi-option reports use blank-line sections + `---` divider + standalone numbered options marking the recommended choice; quiet turns reply exact `NO_REPLY`. | `COS_REPORTING_CONTRACT` in `lib/state.js` + `validateCosReportingPromptText` regression gate in `test/cos-contract-w4.test.js` |
| `buildCoSSystemPrompt` stays <= 3500 chars and static-cache-safe; merged auto-relay boilerplate stays >= 60% below the 2030-char baseline (measured against live `buildAutoRelayReminderText()`, never copied literals). | `test/cos-contract-w4.test.js` (`W4: buildCoSSystemPrompt`, `W4: merged auto-relay boilerplate`) |
