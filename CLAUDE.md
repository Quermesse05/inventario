# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Inventory web app for a "Quermesse" (raffle/charity stall): look up an item by number to find its shelf, and mark it as gone ("já saiu"). All UI text, messages and code comments are in European Portuguese (pt-PT).

## Running

Static site with no build step or linter. Serve the folder and open `index.html`, e.g. `python -m http.server 8000`.

- There is only one backend configured: running locally reads and writes the same Supabase project as the deployed site.
- Signup confirmation and password-reset emails redirect to the hard-coded `SITE_URL` in `script.js` (a GitHub Pages URL), not to localhost.

Tests live in `testes/`, which is git-ignored on purpose (not published), so it may be missing in a fresh clone. They drive the installed Chrome against a simulated Supabase: `cd testes && npm install && node correr.js [filter]`, e.g. `node correr.js importar`.

## Architecture

- `index.html`: all markup for every screen, toggled with the `hidden` attribute. Loads supabase-js v2 from a CDN, then `script.js`.
- `script.js`: the whole app in one IIFE, vanilla JS. Element IDs are the contract with `index.html`; handlers are attached at load, so removing or renaming an ID breaks the entire script.
- `indexTodo.html`: older self-contained version (inline CSS and JS, no user names or avatars). It is not linked from the app; changes go in `index.html` / `script.js` / `style.css`.

### Supabase backend

The schema and access policies are not in this repo. Tables, as used by the client:

- `profiles`: `id` (the auth user id), `name`, `email`, `role`. The client never inserts rows here; login fails with an error and signs out if the row is missing. Signup sends `name` as user metadata.
- `items`: `id`, `number`, `name`, `shelf`, `description`, `sold`, `sold_at`, `created_by`. `number` is handled as a string and sorted numerically on the client.

Roles are `utilizador` (search only), `gestor` (also manages items) and `admin` (also manages users). Client checks (`canManage()`, hidden tabs) only control the UI, so real enforcement has to be in Supabase policies. Updates and deletes chain `.select()` and treat zero returned rows as "no permission", because a policy-blocked write returns no error.

Constraints: Supabase Free plan, no Realtime. Other devices are kept in sync by polling.

### Session

- `onAuthStateChange` → `handleSession` loads the profile, sets the `me` / `role` globals and shows the app. Calls are deferred with `setTimeout(…, 0)` to avoid calling Supabase inside the auth callback; keep that. For the user already signed in (token renewal, returning to the page) it returns early, so the current tab and data stay.
- Sessions expire after 2 days without user input. The last activity is in localStorage (`ACTIVITY_KEY`), shared between tabs; a missing value means expired or signed out. Polling and token renewal must never write it.
- Every sign-in path calls `startCount()` before the request and undoes it on failure. Email links count only if the resulting session has the token from the URL (`settleLink`).
- End a session with `endSession(text)`, never `sb.auth.signOut()` directly: it also clears the UI, tells the other tabs and works offline. New per-user state must be reset in `clearData`.
- The `recovering` flag stops `handleSession` from replacing the new-password form during `PASSWORD_RECOVERY`. `pendingSession` holds a valid session whose profile could not be loaded yet, and is retried.
- `fetchSignedIn` rejects database requests that would go out with only the publishable key. Otherwise a failed token renewal makes RLS return empty lists that look like deleted data.

### Data refresh

- `check` runs every 30 s, on returning to the page and on reconnecting: expiry first, then `refresh`, which reloads the user's own role and the active view. Hidden pages do not poll.
- After a successful write, call `notify({ type: "data" })` so other tabs refresh (BroadcastChannel, with the `storage` event as fallback).
- Functions in `LOADERS` return an error or nothing, keep the current data on failure, and discard stale responses by comparing `seq`.
- `fetchAllItems` pages by last `id` and works with any "Max rows" setting. Search repeats `lastSearch`, not the text in the input.
- Render lists with `draw(box, name, entries)`, which replaces only rows whose `sig` changed. State that must survive a redraw lives outside the DOM (`armed` for delete confirmation, `pendingRoles` for unsaved roles).

### Excel import

- Flow: `prepareImport` (load library, read, `parseSheet`, `compareWithInventory`) → `renderPreview` → `runImport` → `renderReport`. Nothing is written before the confirm button.
- `read-excel-file` is loaded from the CDN on first use, with a pinned version and an integrity hash. Changing the version means changing `XLSX_HASH` too. Cells with Excel errors arrive as empty.
- Repeated numbers are never resolved silently: existing items are kept unless the user chooses to replace them, and rows repeated inside the file need a choice. Replacing updates name, shelf and (if the column exists) description, never `sold`.
- `runImport` re-reads the inventory before writing, inserts in batches and stops at the first error, then re-reads to find out what was actually saved. After each `await`, check `alive()`.

### Conventions in `script.js`

- Build DOM with `el(tag, cls, text)`, which uses `textContent`; do not put user data in `innerHTML`.
- Show status through `say(id, text, isErr)`, and add translations of Supabase auth errors to the map in `traduzir`.
- `soldButton` / `deleteButton` take an `after` callback (a loader) to refresh whichever view they are in. Delete needs a second click to confirm.

### `style.css`

It has two layers: base rules first, then a "Visual da Quermesse" section that redefines `:root` variables and many of the same selectors. The later section wins, so check there before editing a base rule. Mobile overrides are in the `max-width: 560px` block at the end; `script.js` uses the same breakpoint for the profile menu's `aria-expanded`.
