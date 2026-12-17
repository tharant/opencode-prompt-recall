/**
 * Shared prompt-history core: reads a session's user prompts from the host's
 * paged message API, pages backwards, and models the Up/Down browse state.
 *
 * Nothing here writes: no matter which frontend consumes it, the session's
 * messages remain the only history.
 */

export type PromptEntry = {
  sessionID: string
  text: string
  created: number
}

export type PromptMessage = {
  type: string
  text?: string
  time: { created: number }
}

export type SessionSummary = {
  id: string
  title?: string
  parentID?: string
  time: { updated: number }
}

export type PromptPage = {
  prompts: PromptEntry[]
  older?: string
}

export type ProjectSession = {
  sessionID: string
  title: string
  prompts: PromptEntry[]
}

export type HistoryClient = {
  readonly session: {
    list(input: {
      project?: string
      limit?: number
      order?: "asc" | "desc"
      archived?: boolean
      parentID?: string | null
      cursor?: string
    }): Promise<{ readonly data: readonly SessionSummary[] }>
    get(input: { sessionID: string }): Promise<{ readonly projectID: string }>
    readonly message: {
      list(input: {
        sessionID: string
        limit?: number
        order?: "asc" | "desc"
        cursor?: string
        type?: "user"
      }): Promise<{
        readonly data: readonly PromptMessage[]
        readonly cursor: { readonly previous?: string | null }
      }>
    }
  }
}

/** One page of prompts. `cursor` is the API's `cursor.previous`, if any. */
export type PageFetcher = (cursor?: string) => Promise<PromptPage>

/** The bounds the design fixes: 100 messages per page, 2,000 messages, 500 prompts per session. */
export const PAGE_SIZE = 100
export const MAX_PROMPTS = 500
export const MAX_PAGES = 20
export const PROJECT_SESSION_LIMIT = 100
export const PROJECT_MAX_PROMPTS = 500
export const PROJECT_CONCURRENCY = 4

const DEFAULT_PREVIEW_LENGTH = 80

/** Keep user messages with non-empty text, in the order the API returned them. */
export function extractPrompts(
  messages: readonly PromptMessage[],
  sessionID: string,
): PromptEntry[] {
  const entries: PromptEntry[] = []
  for (const message of messages) {
    if (message.type !== "user") continue
    if (message.text === undefined || message.text.trim().length === 0) continue
    entries.push({ sessionID, text: message.text, created: message.time.created })
  }
  return entries
}

/** Collapse runs of consecutive prompts with the same text. */
export function dedupePrompts(entries: readonly PromptEntry[]): PromptEntry[] {
  const deduped: PromptEntry[] = []
  for (const entry of entries) {
    if (deduped.length > 0 && deduped[deduped.length - 1].text === entry.text) continue
    deduped.push(entry)
  }
  return deduped
}

/** Collapse whitespace to one line and truncate with an ellipsis. */
export function previewPrompt(text: string, max = DEFAULT_PREVIEW_LENGTH): string {
  const collapsed = text.replace(/\s+/g, " ").trim()
  if (collapsed.length <= max) return collapsed
  return `${collapsed.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

/**
 * A compact age for a picker description: `now`, `5m`, `3h`, `2d`, then the
 * ISO date for anything a week or older.
 */
export function relativeAge(created: number, now = Date.now()): string {
  const age = now - created
  if (!Number.isFinite(age) || age < 60_000) return "now"
  if (age < 3_600_000) return `${Math.floor(age / 60_000)}m`
  if (age < 86_400_000) return `${Math.floor(age / 3_600_000)}h`
  if (age < 7 * 86_400_000) return `${Math.floor(age / 86_400_000)}d`
  return new Date(created).toISOString().slice(0, 10)
}

/**
 * Build the fetch for one session's newest page, then older pages through the
 * cursor. Each page is filtered to user prompts and deduped.
 */
export function pageFetcher(client: HistoryClient, sessionID: string): PageFetcher {
  return async (cursor) => {
    const result = await client.session.message.list({
      sessionID,
      limit: PAGE_SIZE,
      order: "desc",
      type: "user",
      cursor,
    })
    return {
      prompts: dedupePrompts(extractPrompts(result.data, sessionID)),
      older: result.cursor.previous ?? undefined,
    }
  }
}

/**
 * Accumulates pages from a {@link PageFetcher}. Pages arrive newest first, so
 * appending walks backwards in time; duplicates spanning a page boundary are
 * dropped, and the total stops at `maxPrompts` or `maxPages`, whichever comes
 * first. A cursor that does not advance (the page returns the cursor it was
 * given, or one already used) ends paging instead of looping forever.
 */
export class PromptPager {
  readonly #fetchPage: PageFetcher
  readonly #maxPrompts: number
  readonly #maxPages: number
  #entries: PromptEntry[] = []
  #cursor: string | undefined
  #started = false
  #exhausted = false
  #pages = 0
  readonly #seenCursors = new Set<string>()
  #pending: Promise<void> | undefined

  constructor(fetchPage: PageFetcher, maxPrompts = MAX_PROMPTS, maxPages = MAX_PAGES) {
    this.#fetchPage = fetchPage
    this.#maxPrompts = Math.max(0, maxPrompts)
    this.#maxPages = Math.max(0, maxPages)
    if (this.#maxPrompts === 0 || this.#maxPages === 0) this.#exhausted = true
  }

  get prompts(): readonly PromptEntry[] {
    return this.#entries
  }

  get exhausted(): boolean {
    return this.#exhausted
  }

  /** Load the newest page once. A failed fetch leaves the pager retryable. */
  async ensure(): Promise<void> {
    if (this.#started || this.#exhausted) return
    if (this.#pending) return this.#pending
    this.#pending = this.#load(undefined)
    try {
      await this.#pending
    } finally {
      this.#pending = undefined
    }
  }

  /**
   * Load older pages until one appends a new prompt. Returns false when the
   * pager is exhausted or another load is already in flight.
   */
  async older(): Promise<boolean> {
    if (!this.#started) {
      await this.ensure()
      return false
    }
    while (!this.#exhausted) {
      if (this.#pending) return false
      const before = this.#entries.length
      this.#pending = this.#load(this.#cursor)
      try {
        await this.#pending
      } finally {
        this.#pending = undefined
      }
      if (this.#entries.length > before) return true
    }
    return false
  }

  /** Load every remaining page, up to the maximum. */
  async all(): Promise<readonly PromptEntry[]> {
    await this.ensure()
    while (!this.#exhausted) {
      if (!(await this.older())) break
    }
    return this.#entries
  }

  async #load(cursor: string | undefined): Promise<void> {
    if (this.#exhausted) return
    const page = await this.#fetchPage(cursor)
    if (cursor !== undefined) this.#seenCursors.add(cursor)
    const next = [...this.#entries]
    for (const entry of page.prompts) {
      if (next.length >= this.#maxPrompts) break
      const last = next[next.length - 1]
      if (last !== undefined && last.text === entry.text) continue
      next.push(entry)
    }
    this.#entries = next
    this.#pages += 1
    const older = page.older
    // A cursor that is missing, unchanged, or already used cannot advance.
    const advances =
      older !== undefined && older !== cursor && !this.#seenCursors.has(older)
    this.#cursor = advances ? older : undefined
    this.#started = true
    if (
      !advances ||
      this.#entries.length >= this.#maxPrompts ||
      this.#pages >= this.#maxPages
    ) {
      this.#exhausted = true
    }
  }
}

/** Browse state for Up/Down: an index into the loaded prompts, newest first. */
export type BrowseState = {
  readonly index: number
  readonly draft: string
}

export function beginBrowse(draft: string): BrowseState {
  return { index: 0, draft }
}

/** Step older, clamped to the oldest loaded prompt. */
export function browseOlder(state: BrowseState, count: number): BrowseState {
  const oldest = Math.max(0, count - 1)
  if (state.index >= oldest) return state
  return { ...state, index: state.index + 1 }
}

/** Step newer, or null past the newest prompt so the caller restores the draft. */
export function browseNewer(state: BrowseState): BrowseState | null {
  if (state.index <= 0) return null
  return { ...state, index: state.index - 1 }
}

export function browseEntry(
  state: BrowseState,
  prompts: readonly PromptEntry[],
): PromptEntry | undefined {
  return prompts[state.index]
}

export async function fetchSessionProjectID(
  client: HistoryClient,
  sessionID: string,
): Promise<string | undefined> {
  const result = await client.session.get({ sessionID })
  return result.projectID || undefined
}

/**
 * Recent-history search across one project: the 100 most recently updated root
 * sessions, one newest user-message page each (concurrency 4), current session
 * first, capped at 500 prompts total. Archived and child sessions are excluded
 * by the list query.
 */
export async function fetchProjectPrompts(
  client: HistoryClient,
  projectID: string,
  currentSessionID: string,
): Promise<ProjectSession[]> {
  const listed = await client.session.list({
    project: projectID,
    limit: PROJECT_SESSION_LIMIT,
    order: "desc",
    archived: false,
    parentID: null,
  })

  const sessions = [...listed.data]
  const currentIndex = sessions.findIndex((session) => session.id === currentSessionID)
  if (currentIndex > 0) {
    const [current] = sessions.splice(currentIndex, 1)
    sessions.unshift(current)
  }

  const groups: Array<ProjectSession | undefined> = new Array(sessions.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < sessions.length) {
      const index = next
      next += 1
      const summary = sessions[index]
      try {
        const result = await client.session.message.list({
          sessionID: summary.id,
          limit: PAGE_SIZE,
          order: "desc",
          type: "user",
        })
        groups[index] = {
          sessionID: summary.id,
          title: summary.title ?? "Untitled",
          prompts: dedupePrompts(extractPrompts(result.data, summary.id)),
        }
      } catch {
        // One session's failed fetch must not hide the rest of the project.
        groups[index] = undefined
      }
    }
  }

  await Promise.all(
    Array.from(
      { length: Math.min(PROJECT_CONCURRENCY, sessions.length) },
      () => worker(),
    ),
  )

  const projectSessions: ProjectSession[] = []
  let total = 0
  for (const group of groups) {
    if (group === undefined || total >= PROJECT_MAX_PROMPTS) continue
    const prompts = group.prompts.slice(0, PROJECT_MAX_PROMPTS - total)
    total += prompts.length
    if (prompts.length > 0) projectSessions.push({ ...group, prompts })
  }
  return projectSessions
}
