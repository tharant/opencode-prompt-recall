/**
 * Desktop `ctrl+r` picker: a custom dialog, not the host's select dialog.
 *
 * A host dialog's confirm keystroke can reach the composer and submit the
 * draft, so this picker owns Enter itself and installs a one-shot capture
 * guard before it closes. It never sends, and cancelling leaves the draft and
 * its attachments untouched.
 */

import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import { armEnterGuard, clearPendingGuard } from "./guard.ts"
import {
  filterRows,
  rowDescription,
  rowLabel,
  type PickerRow,
} from "./picker.ts"

export type PromptPickerProps = {
  /** This session's prompts, newest first, as `sessionRows` builds them. */
  readonly sessionRows: readonly PickerRow[]
  /** Loads the project's rows on demand, when the user switches scope. */
  readonly loadProject: () => Promise<readonly PickerRow[]>
  /** Puts a picked prompt in the composer. */
  readonly onPick: (text: string) => void
  /** Closes the dialog. */
  readonly close: () => void
}

type Scope = "session" | "project"

/** The picker's own list state; the rows themselves come from the core. */
export function PromptPicker(props: PromptPickerProps) {
  const ctx = usePlugin()
  const [scope, setScope] = createSignal<Scope>("session")
  const [query, setQuery] = createSignal("")
  const [active, setActive] = createSignal(0)
  const [loading, setLoading] = createSignal(false)
  const [project, setProject] = createSignal<readonly PickerRow[]>([])
  let projectRequested = false

  const rows = createMemo<readonly PickerRow[]>(() =>
    scope() === "session" ? props.sessionRows : project(),
  )
  const filtered = createMemo(() => filterRows(rows(), query()))
  const prompts = createMemo(() => filtered().filter((row) => row.kind === "prompt"))
  const emptyLabel = createMemo(() => {
    const empty = filtered().find((row) => row.kind === "empty")
    if (empty?.kind === "empty") return empty.message
    // The scope has prompts, so an empty filtered list means the query missed.
    return rows().some((row) => row.kind === "prompt") ? "No matches" : "No prompts"
  })

  const current = () => Math.min(active(), Math.max(0, prompts().length - 1))

  const rowElements = new Map<PickerRow, HTMLElement>()
  let wrapper: HTMLDivElement | undefined

  // The list scrolls; keep the highlighted row visible as ArrowUp/Down move it.
  createEffect(() => {
    const row = prompts()[current()]
    if (row === undefined) return
    rowElements.get(row)?.scrollIntoView({ block: "nearest" })
  })

  /** Keep typing in the search field after a keyboard scope switch. */
  const focusSearch = () => {
    wrapper?.querySelector<HTMLInputElement>("input")?.focus()
  }

  const loadProject = () => {
    if (projectRequested) return
    projectRequested = true
    setLoading(true)
    void props
      .loadProject()
      .then((loaded) => {
        setProject(loaded)
        // Only reset the highlight if the user is still looking at project
        // scope; switching back to session must keep its row position.
        if (scope() === "project") setActive(0)
      })
      .catch(() => {
        // The caller already reported the failure; keep the picker usable and
        // let a later scope switch retry.
        projectRequested = false
        setProject([])
        if (scope() === "project") setActive(0)
      })
      .finally(() => setLoading(false))
  }

  const switchScope = () => {
    const next: Scope = scope() === "session" ? "project" : "session"
    setScope(next)
    setQuery("")
    setActive(0)
    if (next === "project") loadProject()
    // Mouse activation already keeps focus in the search field (mousedown is
    // prevented); this also restores it after a keyboard activation of the row.
    focusSearch()
  }

  const move = (delta: number) => {
    const list = prompts()
    if (list.length === 0) return
    const index = current() + delta
    if (index < 0 || index >= list.length) return
    setActive(index)
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault()
      move(1)
      return
    }
    if (event.key === "ArrowUp") {
      event.preventDefault()
      move(-1)
    }
  }

  const pick = (row: PickerRow | undefined) => {
    if (row?.kind !== "prompt") return
    // Before close(): the confirmation Enter must not reach the composer.
    armEnterGuard()
    props.onPick(row.prompt.text)
    props.close()
  }

  onCleanup(() => {
    // The listeners armed by pick() live on `window`, not on this component:
    // dropping our handle here does not disarm them, and it must not. Closing
    // unmounts the picker at once, and the guard has to stay listening for the
    // Enter that confirmed the pick. It releases itself on that Enter or after
    // 300ms, so it cannot leak.
    clearPendingGuard()
  })

  return (
    <ctx.ui.Dialog
      title="Prompt history"
      description="Pick a prompt to put back in the composer."
      size="large"
      footer={
        <div
          style={{
            display: "flex",
            "align-items": "center",
            "justify-content": "space-between",
            gap: "8px",
            width: "100%",
          }}
        >
          <span style={{ "font-size": "11px", opacity: 0.6 }}>
            {scope() === "project" ? "Recent sessions only" : ""}
          </span>
          <ctx.ui.Button onClick={props.close}>Cancel</ctx.ui.Button>
        </div>
      }
    >
      <div
        ref={(element) => {
          wrapper = element
        }}
        style={{
          display: "flex",
          "flex-direction": "column",
          gap: "8px",
          "min-height": "0",
        }}
        onKeyDown={onKeyDown}
      >
        <ctx.ui.TextInput
          type="search"
          autofocus
          label="Search prompts"
          placeholder="Search prompts"
          value={query()}
          onInput={(value) => {
            setQuery(value)
            setActive(0)
          }}
          onSubmit={() => pick(prompts()[current()])}
        />

        <button
          type="button"
          aria-pressed={scope() === "project"}
          onClick={switchScope}
          onMouseDown={(event) => event.preventDefault()}
          style={{
            display: "flex",
            "align-items": "center",
            gap: "6px",
            width: "100%",
            padding: "6px 8px",
            border: "1px solid var(--color-border-weak, rgba(127,127,127,0.25))",
            "border-radius": "6px",
            background: "transparent",
            color: "inherit",
            "font-size": "12px",
            "text-align": "left",
            cursor: "pointer",
          }}
        >
          <span aria-hidden="true">↔</span>
          <span>{rowLabel({ kind: "scope", scope: scope() })}</span>
        </button>

        <Show
          when={!loading() || scope() === "session"}
          fallback={
            <div
              style={{
                display: "flex",
                "justify-content": "center",
                padding: "12px",
              }}
            >
              <ctx.ui.Loader />
            </div>
          }
        >
          <div
            role="listbox"
            aria-label="Prompts"
            style={{
              display: "flex",
              "flex-direction": "column",
              gap: "2px",
              "max-height": "360px",
              "overflow-y": "auto",
            }}
          >
            <For each={prompts()}>
              {(row, index) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={index() === current()}
                  ref={(element) => {
                    rowElements.set(row, element)
                  }}
                  onClick={() => pick(row)}
                  onMouseEnter={() => setActive(index())}
                  style={{
                    display: "flex",
                    "flex-direction": "column",
                    "align-items": "flex-start",
                    gap: "2px",
                    width: "100%",
                    padding: "6px 8px",
                    border: "none",
                    "border-radius": "6px",
                    background:
                      index() === current()
                        ? "var(--color-surface-hover, rgba(127,127,127,0.16))"
                        : "transparent",
                    color: "inherit",
                    "text-align": "left",
                    cursor: "pointer",
                  }}
                >
                  <span
                    style={{
                      "font-size": "13px",
                      "max-width": "100%",
                      overflow: "hidden",
                      "text-overflow": "ellipsis",
                      "white-space": "nowrap",
                    }}
                  >
                    {rowLabel(row)}
                  </span>
                  <Show when={rowDescription(row)}>
                    {(description) => (
                      <span style={{ "font-size": "11px", opacity: 0.6 }}>
                        {description()}
                      </span>
                    )}
                  </Show>
                </button>
              )}
            </For>

            <Show when={prompts().length === 0}>
              <div style={{ padding: "8px", "font-size": "12px", opacity: 0.6 }}>
                {emptyLabel()}
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </ctx.ui.Dialog>
  )
}
