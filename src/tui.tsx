/**
 * TUI frontend: session-scoped prompt history on Up/Down and `ctrl+r`.
 *
 * Two separate histories exist in the TUI: the host's global prompt history
 * (bound to the same keys) and this plugin's session history. The layer sits at
 * priority 50 in `base` mode, owns a key only at a caret boundary with an empty
 * draft or an active browse, and otherwise returns `false` so the host keeps
 * both caret movement and its global history.
 */

import { Plugin } from "@opencode/plugin/tui"
import {
  PromptPager,
  beginBrowse,
  browseEntry,
  browseNewer,
  browseOlder,
  fetchProjectPrompts,
  fetchSessionProjectID,
  pageFetcher,
  type BrowseState,
  type HistoryClient,
  type PromptEntry,
} from "./history.ts"
import {
  filterRows,
  projectRows,
  rowDescription,
  rowLabel,
  sessionRows,
  type PickerRow,
} from "./picker.ts"

type TuiContext = Parameters<Parameters<typeof Plugin.define>[0]["setup"]>[0]

/** The subset of the host's focused editor this plugin reads and writes. */
type EditorLike = {
  readonly plainText: string
  cursorOffset: number
  setText(text: string): void
  traits?: { status?: string }
  isDestroyed?: boolean
}

type Scope = "session" | "project"

/** Enough of the host route to find the current session on either shape. */
type RouteLike = {
  type?: string
  name?: string
  sessionID?: string
  params?: { sessionID?: string }
}

type Option<Value> = {
  title: string
  value: Value
  description?: string
  category?: string
  disabled?: boolean
}

function readRoute(value: unknown): RouteLike | undefined {
  if (typeof value === "object" && value !== null) return value as RouteLike
  return undefined
}

/**
 * Hosts expose the current route as `context.route.current` (a property, or a
 * function on some hosts); 2.2.x exposes the same route through
 * `context.ui.router.current`.
 */
function routeOf(context: TuiContext): RouteLike | undefined {
  const legacy = context as unknown as { route?: { current?: unknown } }
  if (legacy.route !== undefined) {
    const current = legacy.route.current
    const value =
      typeof current === "function"
        ? (current as () => unknown).call(legacy.route)
        : current
    const route = readRoute(value)
    if (route !== undefined) return route
  }
  const router = context.ui.router as unknown as { current?: unknown }
  const current = router.current
  return readRoute(
    typeof current === "function" ? (current as () => unknown).call(router) : current,
  )
}

function sessionIDOf(route: RouteLike | undefined): string | undefined {
  if (route === undefined) return undefined
  if (route.type === "session") return route.sessionID
  if (route.name === "session") return route.sessionID ?? route.params?.sessionID
  return undefined
}

/**
 * 2.2.x lists messages at `client.message.list`; the shared core models the
 * newer `session.message.list` name. This adapter is the client seam.
 */
function historyClient(client: TuiContext["client"]): HistoryClient {
  return {
    session: {
      list: (input) => client.session.list(input),
      get: (input) => client.session.get(input),
      message: {
        list: (input) =>
          client.message.list({
            sessionID: input.sessionID,
            limit: input.limit,
            // Older hosts reject `order` on a cursor page; the cursor carries it.
            ...(input.cursor === undefined ? { order: input.order } : {}),
            cursor: input.cursor,
            type: input.type,
          }),
      },
    },
  }
}

function resolveEditor(context: TuiContext): EditorLike | undefined {
  const candidate = context.renderer.currentFocusedEditor as unknown as
    | Partial<EditorLike>
    | null
    | undefined
  if (
    candidate === null ||
    candidate === undefined ||
    typeof candidate.plainText !== "string" ||
    typeof candidate.cursorOffset !== "number" ||
    typeof candidate.setText !== "function" ||
    candidate.isDestroyed === true
  ) {
    return undefined
  }
  if (candidate.traits?.status === "SHELL") {
    return undefined
  }
  // Do not guard on `traits.suspend`: older hosts set it on the focused editor
  // whenever their keymap owns the keys, so honoring it would yield every key
  // to global history even in normal mode.
  return candidate as EditorLike
}

function atCaretBoundary(editor: EditorLike, text: string): boolean {
  return editor.cursorOffset === 0 || editor.cursorOffset === text.length
}

function destroyed(editor: EditorLike): boolean {
  return editor.isDestroyed === true
}

function toOption(row: PickerRow, query: string): Option<PickerRow> {
  return {
    title: rowLabel(row),
    value: row,
    description: rowDescription(row) || undefined,
    category: row.kind === "prompt" ? row.sessionTitle : undefined,
    // The host ignores `current` when a custom search is supplied, so a
    // query-less Enter would always hit the pinned scope row. Hiding it while
    // filtering lets Enter pick the first matching prompt; clear the query to
    // switch scope again. The empty row is never selectable.
    disabled:
      row.kind === "empty" || (row.kind === "scope" && query.trim().length > 0),
  }
}

export default Plugin.define({
  id: "prompt-recall",
  setup(context) {
    const client = historyClient(context.client)
    let activeSessionID: string | undefined
    let pager: PromptPager | undefined
    let browse: BrowseState | undefined
    let previousLoading = false
    let searching = false

    const liveSessionID = (): string | undefined => sessionIDOf(routeOf(context))

    const ensureSession = (sessionID: string, fresh = false): PromptPager => {
      if (fresh || activeSessionID !== sessionID || pager === undefined) {
        activeSessionID = sessionID
        pager = new PromptPager(pageFetcher(client, sessionID))
        browse = undefined
      }
      return pager
    }

    const failed = () => {
      context.ui.toast.show({
        message: "Could not load prompt history",
        variant: "error",
      })
    }

    const loadPrevious = async (
      editor: EditorLike,
      sessionID: string,
      activePager: PromptPager,
      startText: string,
      stepping: boolean,
    ) => {
      previousLoading = true
      const unchanged = (): boolean =>
        liveSessionID() === sessionID &&
        pager === activePager &&
        !destroyed(editor) &&
        editor.plainText === startText
      try {
        await activePager.ensure()
        if (!unchanged()) return
        if (activePager.prompts.length === 0) {
          browse = undefined
          pager = undefined
          return
        }

        let state: BrowseState
        if (!stepping) {
          state = beginBrowse(startText)
        } else {
          const before = browse ?? beginBrowse(startText)
          let stepped = browseOlder(before, activePager.prompts.length)
          if (stepped === before && !activePager.exhausted) {
            await activePager.older()
            if (!unchanged()) return
            stepped = browseOlder(before, activePager.prompts.length)
          }
          state = stepped
        }

        const entry = browseEntry(state, activePager.prompts)
        if (entry === undefined) return
        if (!unchanged()) return
        browse = state
        editor.setText(entry.text)
        editor.cursorOffset = 0
      } catch {
        if (liveSessionID() === sessionID) failed()
      } finally {
        previousLoading = false
      }
    }

    const previous = (): false | void => {
      const editor = resolveEditor(context)
      if (editor === undefined) return false
      const sessionID = sessionIDOf(routeOf(context))
      if (sessionID === undefined) return // Home: swallow Up
      let activePager = ensureSession(sessionID)

      const text = editor.plainText
      if (browse !== undefined && browseEntry(browse, activePager.prompts)?.text !== text) {
        browse = undefined
        pager = undefined
      }
      if (!atCaretBoundary(editor, text)) return false
      if (text.length > 0 && browse === undefined) return false
      if (previousLoading) return // swallow repeats while a page loads

      if (browse === undefined) {
        // A fresh browse refetches the newest page, so a prompt sent after an
        // earlier empty result or picker visit is visible immediately.
        activePager = ensureSession(sessionID, true)
      }
      void loadPrevious(editor, sessionID, activePager, text, browse !== undefined)
    }

    const next = (): false | void => {
      const editor = resolveEditor(context)
      if (editor === undefined) return false
      const sessionID = sessionIDOf(routeOf(context))
      if (sessionID === undefined) return // Home: swallow Down
      const activePager = ensureSession(sessionID)

      if (browse === undefined) return false
      const text = editor.plainText
      if (!atCaretBoundary(editor, text)) return false

      if (browseEntry(browse, activePager.prompts)?.text !== text) {
        browse = undefined
        pager = undefined
        return false
      }

      const newer = browseNewer(browse)
      if (newer === null) {
        const draft = browse.draft
        browse = undefined
        pager = undefined
        if (liveSessionID() !== sessionID) return false
        editor.setText(draft)
        editor.cursorOffset = draft.length
        return
      }

      const entry = browseEntry(newer, activePager.prompts)
      if (entry === undefined) {
        browse = undefined
        pager = undefined
        return
      }
      if (liveSessionID() !== sessionID) return false
      browse = newer
      editor.setText(entry.text)
      editor.cursorOffset = entry.text.length
    }

    const pick = async (sessionID: string, scope: Scope): Promise<PromptEntry | undefined> => {
      if (liveSessionID() !== sessionID) return undefined
      const activePager = ensureSession(sessionID, true)
      let rows: PickerRow[]
      if (scope === "session") {
        const prompts = await activePager.all()
        if (liveSessionID() !== sessionID) return undefined
        rows = sessionRows(prompts)
      } else {
        const projectID = await fetchSessionProjectID(client, sessionID)
        if (liveSessionID() !== sessionID) return undefined
        const groups =
          projectID === undefined
            ? []
            : await fetchProjectPrompts(client, projectID, sessionID)
        if (liveSessionID() !== sessionID) return undefined
        rows = projectRows(groups)
      }
      if (rows.length === 0) return undefined

      const search = (query: string): Option<PickerRow>[] =>
        filterRows(rows, query).map((row) => toOption(row, query))

      const selected = await context.ui.dialog.select<PickerRow>({
        title: scope === "session" ? "Prompt history" : "Project prompt history",
        placeholder: "Search prompts",
        options: search(""),
        search: (query) => search(query),
      })
      if (liveSessionID() !== sessionID) return undefined
      if (selected === undefined) return undefined
      if (selected.kind === "scope") {
        return pick(sessionID, selected.scope === "session" ? "project" : "session")
      }
      if (selected.kind === "prompt") return selected.prompt
      return undefined
    }

    const openSearch = (): false | void => {
      const editor = resolveEditor(context)
      if (editor === undefined) return false
      const sessionID = sessionIDOf(routeOf(context))
      if (sessionID === undefined) return false // keep session rename
      if (searching) return

      searching = true
      void (async () => {
        try {
          const chosen = await pick(sessionID, "session")
          if (chosen === undefined) return
          if (liveSessionID() !== sessionID || destroyed(editor)) return
          browse = undefined
          pager = undefined
          editor.setText(chosen.text)
          editor.cursorOffset = chosen.text.length
        } catch {
          if (liveSessionID() === sessionID) failed()
        } finally {
          // The picker is closed here on pick or cancel; never reuse its pages.
          browse = undefined
          pager = undefined
          searching = false
        }
      })()
    }

    context.keymap.layer(() => ({
      priority: 50,
      commands: [
        {
          id: "prompt-recall.previous",
          title: "Previous prompt in this session",
          group: "Prompt",
          bind: "up",
          run: previous,
        },
        {
          id: "prompt-recall.next",
          title: "Next prompt in this session",
          group: "Prompt",
          bind: "down",
          run: next,
        },
        {
          id: "prompt-recall.search",
          title: "Search session prompt history",
          group: "Prompt",
          bind: "ctrl+r",
          run: openSearch,
        },
      ],
    }))
  },
})
