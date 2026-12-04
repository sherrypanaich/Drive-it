# Contributing to Drive it

Drive it is a small, dependency-free app: one Node server and one HTML page. Keep it that way.

## Ground rules

- **No npm packages.** The server runs on plain Node 22 or newer. The page uses only what the browser gives it, plus Google Fonts. If a feature needs a library, it probably doesn't belong.
- **The maths lives in `drive.js`, once.** The server, the page, the assistant connector and the tests all load the same file. Never copy a formula into the page or `mcp.js`.
- **Money is integer cents, distance is km, times are milliseconds, days are `YYYY-MM-DD`.** Always.
- **Tax numbers carry their year and their source.** The CRA limits, CPP rates and Ontario's minimum wage sit in tables at the top of `drive.js`. When a new year's numbers are published, add a row; don't change an old one.
- **Your driving is yours.** Every record carries `by` (set by the server, never taken from the page) and nobody else can read or change it. A new collection needs a rule in `recordProblem`, and a case in `test/server.test.js` that someone else can't see it.
- **The server doesn't trust the page.** Every record goes through `recordProblem` in `server.js` before it is saved.
- **Every write goes through `writeOps(uid, ops)`**: `/api/write`, `/api/batch` and the assistant (`mcp.js`). It is all or nothing. Don't add a write path around it.
- **Deletes are soft.** A deleted record gets `deletedAt` and leaves every number; use `D.live(list)`.
- **Dates are the laptop's day.** Anything that shows or names a date uses `localDay`, which follows `TZ`, never a UTC slice of `toISOString()`.
- **The car is asked through Home it.** Drive it never holds a Hyundai sign-in. `carReading` asks Home it's `car_report` tool with the linked key, and everything still works by typing the odometer when the car doesn't answer.
- **No AI inside the app.** Assistants connect from outside through `mcp.js`.
- **Estimates, not tax advice.** Wording on the Taxes page says "estimate" and names the rule it follows.
- **Plain language in the UI.** Short sentences, no jargon. Errors say what to do next.
- **Light mode is the reference.** Dark mode must look as good, but don't change light mode to get there.

## Running it

```
node server.js add-user You
node server.js
node --test test/*.test.js
```

## Layout

- `drive.js`: all the maths: km per shift, real pay, the year for taxes, depreciation, CPP, the GST/HST watch, car care, the logbook rows.
- `server.js`: HTTP, storage (`data/db.json`), sessions, live updates (SSE), reminders, receipt photos, spreadsheet files, backups, admin.
- `accounts.js`: invites, email codes (Resend), Google sign-in, password reset, sign-in codes. Shared word for word with Split it and Budget it; a change there needs the same change in those.
- `mcp.js`: the AI-assistant connector (MCP over HTTP, OAuth).
- `links.js`, `public/apps.js`: the "Your apps" button, shared with the other apps.
- `vault.js`: seals the Home it key on disk.
- `push.js`: Web Push without a library.
- `public/shim.js`: makes the page's `claude.use('db')` talk to this server and queues writes made offline.
- `public/sw.js`: installable app, offline cache, notifications.
- `public/index.html`: everything the person sees.

## Before you open a pull request

1. `node --test test/*.test.js` passes (Node 22 or newer). `test/server.test.js` starts the real server on a spare port with an empty data folder.
2. You opened every screen you touched on a phone-sized window, light and dark.
3. `CHANGELOG.md` has a line for people, not for developers.

## Releases

Versions follow `vMAJOR.MINOR.PATCH`: a patch for fixes only, a minor for new features, a major for changes that need people to do something when they update.

1. Add a section to the top of `CHANGELOG.md`, headed `## vX.Y.Z · Month D, YYYY`, with a bold one-line headline, then New, Improved, Fixed, Security and Known issues (leave out any that are empty).
2. Set `VERSION` in `server.js` and `version` in `server.json` and `package.json` to the same number.
3. Before tagging, run `scripts/smoke-docker.sh` on a machine with Docker. The release workflow also runs it.
4. After the pull request is merged, run the Release workflow from the Actions tab with the version. It publishes a GitHub Release from that changelog section.
