/**
 * Desktop frontend: session-scoped prompt history on ArrowUp/ArrowDown and a
 * custom `ctrl+r` picker.
 *
 * The commands are scoped to the composer and `editable`, so they only see keys
 * with focus inside the contenteditable; outside it they decline (`false`) and
 * the host's own bindings, including session rename, still run. The same
 * browse rules as the TUI apply: the key is owned only with an empty draft or
 * while browsing, at a caret boundary, and never in shell mode or a subagent
 * session (`composer.quotable()` is false there).
 */

import { Command, Plugin } from "@opencode/plugin/gui"
import type { Composer, SetupContext } from "@opencode/plugin/gui"
import { PromptPicker } from "./dialog.tsx"
import { COMPOSER_SELECTOR, focusedCaretBoundary } from "./dom.ts"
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
import { projectRows, sessionRows, type PickerRow } from "./picker.ts"

type GuiContext = SetupContext<{}>

type MessageList = HistoryClient["session"]["message"]["list"]

/**
 * The host client as this plugin reads it. `session.list`/`session.get` already
 * match {@link HistoryClient}; hosts expose the message list as
 * `session.message.list` or as a top-level `message.list`, so both are accepted.
 */
type HostClient = {
  readonly session: {
    list(input: Parameters<HistoryClient["session"]["list"]>[0]): ReturnType<
      HistoryClient["session"]["list"]
    >
    get(input: Parameters<HistoryClient["session"]["get"]>[0]): ReturnType<
      HistoryClient["session"]["get"]
    >
    readonly message?: { readonly list?: MessageList }
  }
  readonly message?: { readonly list?: MessageList }
}

function historyClient(ctx: GuiContext): HistoryClient {
  const host = ctx.client as unknown as HostClient
  return {
    session: {
      list: (input) => host.session.list(input),
      get: (input) => host.session.get(input),
      message: {
        list: (input) => {
          const list = host.session.message?.list ?? host.message?.list
          if (typeof list !== "function") {
            throw new Error("The Desktop client exposes no message list")
          }
          // A cursor page carries its own direction; hosts reject an
          // explicit `order` beside a cursor.
          return list({
            sessionID: input.sessionID,
            limit: input.limit,
            ...(input.cursor === undefined ? { order: input.order } : {}),
            cursor: input.cursor,
            type: input.type,
          })
        },
      },
    },
  }
}

export const definition = Plugin.define({
  setup(ctx) {
    // The host replaces `ctx.client` after a server restart; read it where it is
    // used. A pager keeps the fetch closure built from the client current when
    // it was created, and the fresh-pager path replaces it after a restart.
    const client = () => historyClient(ctx)
    let activeSessionID: string | undefined
    let pager: PromptPager | undefined
    let browse: BrowseState | undefined
    let loading = false
    let searching = false

    const failed = () => {
      // The Desktop toast's detail field is `description` (the TUI's is
      // `message`); the detail is carried in the description line.
      ctx.toast.show({
        title: "Prompt history",
        description: "Could not load prompts",
        variant: "error",
      })
    }

    const ensureSession = (sessionID: string, fresh = false): PromptPager => {
      if (fresh || activeSessionID !== sessionID || pager === undefined) {
        activeSessionID = sessionID
        pager = new PromptPager(pageFetcher(client(), sessionID))
        browse = undefined
      }
      return pager
    }

    const atBoundary = (text: string): boolean =>
      text.length === 0 || focusedCaretBoundary() !== "middle"

    const loadPrevious = async (
      composer: Composer,
      sessionID: string,
      activePager: PromptPager,
      startText: string,
      stepping: boolean,
    ) => {
      loading = true
      const unchanged = (): boolean =>
        ctx.sessions.current()?.id === sessionID &&
        ctx.screen.current()?.composer === composer &&
        pager === activePager &&
        composer.text() === startText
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
        // `setText` leaves the caret at the end; never set it by hand.
        composer.setText(entry.text)
      } catch {
        if (ctx.sessions.current()?.id === sessionID) failed()
      } finally {
        loading = false
      }
    }

    const previous = (): false | void => {
      const session = ctx.sessions.current()
      const composer = ctx.screen.current()?.composer
      if (session === undefined || composer === undefined) return false
      if (!composer.focused() || !composer.quotable()) return false

      const sessionID = session.id
      let activePager = ensureSession(sessionID)
      const text = composer.text()
      if (browse !== undefined && browseEntry(browse, activePager.prompts)?.text !== text) {
        browse = undefined
        pager = undefined
      }
      if (!atBoundary(text)) return false
      if (text.length > 0 && browse === undefined) return false
      if (loading) return

      if (browse === undefined) {
        // A fresh browse refetches the newest page, so a prompt sent after an
        // earlier empty result or picker visit is visible immediately.
        activePager = ensureSession(sessionID, true)
      }
      void loadPrevious(composer, sessionID, activePager, text, browse !== undefined)
    }

    const next = (): false | void => {
      const session = ctx.sessions.current()
      const composer = ctx.screen.current()?.composer
      if (session === undefined || composer === undefined) return false
      if (!composer.focused() || !composer.quotable()) return false

      const sessionID = session.id
      const activePager = ensureSession(sessionID)
      if (browse === undefined) return false

      const text = composer.text()
      if (focusedCaretBoundary() === "middle") return false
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
        if (ctx.sessions.current()?.id !== sessionID) return false
        composer.setText(draft)
        return
      }

      const entry = browseEntry(newer, activePager.prompts)
      if (entry === undefined) {
        browse = undefined
        pager = undefined
        return
      }
      if (ctx.sessions.current()?.id !== sessionID) return false
      browse = newer
      composer.setText(entry.text)
    }

    const loadProjectRows = async (sessionID: string): Promise<PickerRow[]> => {
      try {
        const projectID = await fetchSessionProjectID(client(), sessionID)
        if (ctx.sessions.current()?.id !== sessionID) return []
        const groups =
          projectID === undefined
            ? []
            : await fetchProjectPrompts(client(), projectID, sessionID)
        if (ctx.sessions.current()?.id !== sessionID) return []
        return projectRows(groups)
      } catch {
        if (ctx.sessions.current()?.id === sessionID) failed()
        return []
      }
    }

    const openPicker = (sessionID: string, prompts: readonly PromptEntry[]) => {
      ctx.dialogs.open((dialog) => (
        <PromptPicker
          sessionRows={sessionRows(prompts)}
          loadProject={() => loadProjectRows(sessionID)}
          onPick={(text) => {
            // A pick must not write into whichever session is routed now.
            if (ctx.sessions.current()?.id !== sessionID) return
            browse = undefined
            pager = undefined
            ctx.screen.current()?.composer.setText(text)
          }}
          close={() => dialog.close()}
        />
      ))
    }

    const openSearch = (): false | void => {
      const session = ctx.sessions.current()
      const composer = ctx.screen.current()?.composer
      if (session === undefined || composer === undefined) return false
      // Outside the composer (or in shell mode / a subagent session) let the
      // host's built-in `ctrl+r` session rename run.
      if (!composer.focused() || !composer.quotable()) return false
      if (searching) return

      const sessionID = session.id
      searching = true
      void (async () => {
        try {
          const prompts = await ensureSession(sessionID, true).all()
          if (ctx.sessions.current()?.id !== sessionID) return
          openPicker(sessionID, prompts)
        } catch {
          if (ctx.sessions.current()?.id === sessionID) failed()
        } finally {
          searching = false
        }
      })()
    }

    ctx.add(Command, {
      id: "previous",
      title: "Previous prompt in this session",
      group: "Prompt",
      section: "prompt",
      bind: "arrowup",
      scope: COMPOSER_SELECTOR,
      editable: true,
      hidden: true,
      run: previous,
    })

    ctx.add(Command, {
      id: "next",
      title: "Next prompt in this session",
      group: "Prompt",
      section: "prompt",
      bind: "arrowdown",
      scope: COMPOSER_SELECTOR,
      editable: true,
      hidden: true,
      run: next,
    })

    ctx.add(Command, {
      id: "search",
      title: "Search session prompt history",
      group: "Prompt",
      section: "prompt",
      bind: "ctrl+r",
      scope: COMPOSER_SELECTOR,
      editable: true,
      hidden: true,
      run: openSearch,
    })
  },
})

export default definition
