# opencode-prompt-recall

Session-scoped prompt history for [OpenCode](https://opencode.ai) — in the TUI
and Desktop.

Up and Down recall only the current session's prompts, newest first. `ctrl+r`
opens a searchable picker for the session, with one row to widen the search to
the current project's recent sessions. The plugin never sends a prompt, writes
nothing to disk, and reads no data outside the local OpenCode server.

This is not a prompt panel. It replaces the global Up/Down history for the
session you are in, and it works in both the terminal UI and OpenCode Desktop.

## Install from source

The package is not on npm yet. Install it from this repository:

```sh
curl -fsSL https://raw.githubusercontent.com/tharant/opencode-prompt-recall/main/install.sh | sh
```

It requires git, Node.js 20.19+ (24 recommended), and npm. The script:

1. clones this repository to `${XDG_DATA_HOME:-~/.local/share}/opencode-prompt-recall`;
2. runs `npm ci` and `npm run build`;
3. backs up `~/.config/opencode/opencode.json` and adds the install directory to `plugins`;
4. backs up `~/.config/opencode/cli.json` and moves `session.rename` to `ctrl+shift+r`, unless you already customized it;
5. prints how to verify.

It does not use sudo and does not restart OpenCode. Pin a branch or tag with
`PROMPT_RECALL_REF=v0.1.0`, and override paths with `PROMPT_RECALL_DIR`,
`PROMPT_RECALL_CONFIG_DIR`, or `PROMPT_RECALL_REPO`. Set
`PROMPT_RECALL_DISABLE_KEYBIND=1` to leave your keybinds alone. Read
[install.sh](install.sh) first if you prefer; it is a short POSIX script.

Re-running it updates the checkout, rebuilds, and is idempotent on the config.

### Manual install

```sh
git clone https://github.com/tharant/opencode-prompt-recall.git
cd opencode-prompt-recall
npm ci
npm run build
```

Then add the absolute path of that checkout to `plugins` in
`~/.config/opencode/opencode.json`:

```jsonc
{
  "plugins": [
    "/absolute/path/to/opencode-prompt-recall"
  ]
}
```

One entry loads every part: the server part, the TUI part, and the Desktop GUI
part. No separate `cli.json` plugin entry is needed. If the plugin does not
appear after a config change, restart OpenCode. Do not load this checkout and
an npm copy at the same time — both claim Up/Down and `ctrl+r`.

### npm (planned)

When the package is published: `opencode plugin add opencode-prompt-recall`, or
`"plugins": ["opencode-prompt-recall"]`. Until then, use the source install
above.

### TUI: free `ctrl+r`

`ctrl+r` is also OpenCode's session rename. In the TUI the plugin claims
`ctrl+r` while the prompt is focused, so rename moves to another key in
`~/.config/opencode/cli.json`:

```json
{
  "keybinds": {
    "session.rename": "ctrl+shift+r"
  }
}
```

The install script makes this change for you when `session.rename` is still
the default; manual installs need to add it (or set
`PROMPT_RECALL_DISABLE_KEYBIND=1` and keep the collision). On Desktop the
plugin claims `ctrl+r` only inside the composer; rename still works when focus
is elsewhere. The TUI leaves `ctrl+r` alone on Home.

### Uninstall

Remove the install directory from `plugins` in `opencode.json` (or restore the
`.bak-*` file next to it), optionally restore `cli.json` from its backup, and
delete the checkout at `${XDG_DATA_HOME:-~/.local/share}/opencode-prompt-recall`.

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
- On Desktop, the caret lands at a history boundary after a recall (the host's
  `setText` placement), so further Up/Down keep browsing. The TUI sets the
  caret to the start when recalling older prompts.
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
| OpenCode TUI | 2.2.7 and 2.5.1 — live-verified |
| OpenCode Desktop | 2.4.5 — live-verified (clean install; Up/Down, picker, search, scope toggle, no-send pick, native Shift+Up, rename outside the composer) |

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
scripts/
└── configure.mjs OpenCode config merger used by install.sh
```

`install.sh` builds the checkout and calls `scripts/configure.mjs`; it is not
included in the npm tarball.

## License

MIT — see [LICENSE](LICENSE).
