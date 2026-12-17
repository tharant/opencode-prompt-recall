# opencode-prompt-recall

Session-scoped prompt history for [OpenCode](https://opencode.ai) — in the TUI
and Desktop.

Up and Down recall only the current session's prompts, newest first. `ctrl+r`
opens a searchable picker for the session, with one row to widen the search to
the current project's recent sessions. The plugin never sends a prompt, writes
nothing to disk, and reads no data outside the local OpenCode server.

This is not a prompt panel. It replaces the global Up/Down history for the
session you are in, and it works in both the terminal UI and OpenCode Desktop.

## Install

```sh
opencode plugin add opencode-prompt-recall
```

Or add the package to `plugins` in `~/.config/opencode/opencode.json`:

```jsonc
{
  "plugins": ["opencode-prompt-recall"]
}
```

One entry loads every part: the server part, the TUI part, and the Desktop GUI
part. No separate `cli.json` plugin entry is needed. If the plugin does not
appear after a config change, restart OpenCode.

### TUI: free `ctrl+r`

`ctrl+r` is also OpenCode's session rename. In the TUI the plugin claims
`ctrl+r` while the prompt is focused, so move rename to another key in
`~/.config/opencode/cli.json`:

```json
{
  "keybinds": {
    "session.rename": "ctrl+shift+r"
  }
}
```

On Desktop the plugin claims `ctrl+r` only inside the composer; rename still
works when focus is elsewhere. The TUI leaves `ctrl+r` alone on Home.

## Keys and behavior

| Action | TUI | Desktop |
| --- | --- | --- |
| Previous / next session prompt | `up` / `down` | `arrowup` / `arrowdown` |
| Search session prompts | `ctrl+r` | `ctrl+r` |

- **Up / Down** walk the current session's prompts, newest first. Down past the
  newest restores the draft you had before browsing. A session with no prompts
  does nothing — the machine-wide history never appears.
- Up/Down only navigate at a caret boundary (the start or end of the draft).
  Inside a multiline draft they move the caret as usual.
- **`ctrl+r`** opens a searchable picker. The pinned first row switches between
  this session and the current project's recent sessions; switching scope
  clears the query. In the TUI on OpenCode 2.2.x the scope row is hidden while a
  query is active (the host ignores a selected row when custom search is in
  use); clear the query to switch scope.
- Choosing a prompt puts its **text** in the composer. It never sends.
- **Shell mode** and Desktop subagent sessions are left to the host.
- **Desktop** uses a custom dialog so the scope row stays pinned and Enter stays
  inside the picker. A draft's attached files, notes and quotes remain attached
  when you pick (the GUI has no detach-all API). The confirmation keystroke is
  swallowed so it cannot submit them.
- The native Desktop `Shift+Up` global history popover is untouched.

### Scope and limits

- **Session history** is read from the server's paged message API (`user`
  messages only, injected/synthetic messages excluded, consecutive duplicates
  collapsed). At most 100 messages per page, 500 prompts and 20 pages per
  session.
- **Project mode** reads the latest page of the 100 most recently updated root
  sessions in the current project (concurrency 4, 500 prompts total). Archived
  and child sessions are excluded.
- Only prompt text is restored; attachment and quote chips are not recreated.
- On Desktop, `setText` places the caret at the end of a recalled prompt (a
  valid history boundary). The TUI sets the caret to the start when recalling
  older prompts.
- No data is persisted by the plugin. History is fetched fresh for each browse
  or search, so a prompt sent after an earlier Up or picker visit appears
  immediately.

## Privacy

- Reads session messages through the OpenCode client already connected to your
  local server. No files are written, no telemetry is collected, and the plugin
  makes no network requests of its own.
- The plugin never submits a prompt.
- Nothing is stored beyond the in-memory paging cache used while browsing or
  while the picker is open.

## Compatibility

| Host | Status |
| --- | --- |
| OpenCode TUI | 2.2.7 — live-verified |
| OpenCode Desktop | 2.4.2 — target; bundle, typecheck, and build verified, live checklist pending |

The package is built against `@opencode/plugin` 2.5.1. It reads the focused
editor and the Desktop selection directly because the plugin APIs do not expose
the prompt cursor; minor host releases may need small compatibility fixes.
OpenCode Desktop GUI plugins are marked experimental upstream.

## Development

```sh
npm install
npm test          # node --test test/*.test.ts (Node 24)
npm run typecheck # tsc --noEmit
npm run build     # vite build -> dist/gui-experimental.cjs
npm pack --dry-run
```

`dist/gui-experimental.cjs` is generated and committed: Desktop cannot build
TypeScript at runtime. Rebuild it in the same commit as any `src/gui.tsx`
change.

```text
src/
├── index.ts      server part (plugin id and discovery)
├── tui.tsx       TUI keymap layer, picker, and 2.2.x client adapter
├── gui.tsx       Desktop composer-scoped commands
├── dialog.tsx    Desktop custom picker
├── guard.ts      one-shot Enter guard
├── dom.ts        Desktop caret boundary
├── history.ts    extraction, paging, browse state
└── picker.ts     picker rows and filtering
test/             unit tests for the shared core and the Enter guard
```

## License

MIT — see [LICENSE](LICENSE).
