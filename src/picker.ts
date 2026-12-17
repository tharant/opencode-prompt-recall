/**
 * Rows for the `ctrl+r` picker. Both frontends render the same row list; only
 * the widget around it differs (host select vs. the custom Desktop dialog).
 */

import {
  previewPrompt,
  relativeAge,
  type ProjectSession,
  type PromptEntry,
} from "./history.ts"

export type PickerRow =
  | { kind: "scope"; scope: "session" | "project" }
  | { kind: "prompt"; prompt: PromptEntry; sessionTitle?: string }
  | { kind: "empty"; message: string }

const SESSION_SCOPE_LABEL = "Search other sessions in this project…"
const PROJECT_SCOPE_LABEL = "This session only"
const EMPTY_LABEL = "No prompts"

/** This session's prompts, newest first, under the pinned project-scope row. */
export function sessionRows(prompts: readonly PromptEntry[]): PickerRow[] {
  const rows: PickerRow[] = [{ kind: "scope", scope: "session" }]
  if (prompts.length === 0) {
    rows.push({ kind: "empty", message: EMPTY_LABEL })
    return rows
  }
  for (const prompt of prompts) rows.push({ kind: "prompt", prompt })
  return rows
}

/** The project's sessions grouped in order, under the pinned session-scope row. */
export function projectRows(groups: readonly ProjectSession[]): PickerRow[] {
  const rows: PickerRow[] = [{ kind: "scope", scope: "project" }]
  let count = 0
  for (const group of groups) {
    for (const prompt of group.prompts) {
      count += 1
      rows.push({ kind: "prompt", prompt, sessionTitle: group.title })
    }
  }
  if (count === 0) rows.push({ kind: "empty", message: EMPTY_LABEL })
  return rows
}

/**
 * Keep the pinned scope and empty rows, then keep prompt rows whose text or
 * session title contains the query (case-insensitive). An empty query keeps
 * every row in its original order.
 */
export function filterRows(rows: readonly PickerRow[], query: string): PickerRow[] {
  const needle = query.trim().toLowerCase()
  const pinned: PickerRow[] = []
  const prompts: PickerRow[] = []
  for (const row of rows) {
    if (row.kind === "prompt") prompts.push(row)
    else pinned.push(row)
  }
  if (needle.length === 0) return [...pinned, ...prompts]
  return [
    ...pinned,
    ...prompts.filter((row) => {
      if (row.kind !== "prompt") return false
      return (
        row.prompt.text.toLowerCase().includes(needle) ||
        (row.sessionTitle?.toLowerCase().includes(needle) ?? false)
      )
    }),
  ]
}

export function rowLabel(row: PickerRow): string {
  switch (row.kind) {
    case "scope":
      return row.scope === "session" ? SESSION_SCOPE_LABEL : PROJECT_SCOPE_LABEL
    case "prompt":
      return previewPrompt(row.prompt.text)
    case "empty":
      return row.message
  }
}

export function rowDescription(row: PickerRow): string {
  if (row.kind !== "prompt") return ""
  const age = relativeAge(row.prompt.created)
  return row.sessionTitle === undefined ? age : `${age} · ${row.sessionTitle}`
}
