import assert from "node:assert/strict"
import { test } from "node:test"

import {
  beginBrowse,
  browseEntry,
  browseNewer,
  browseOlder,
  dedupePrompts,
  extractPrompts,
  fetchProjectPrompts,
  fetchSessionProjectID,
  pageFetcher,
  previewPrompt,
  PromptPager,
  relativeAge,
  type HistoryClient,
  type PromptEntry,
  type PromptMessage,
  type PromptPage,
} from "../src/history.ts"

function entry(text: string, created = 0, sessionID = "s"): PromptEntry {
  return { sessionID, text, created }
}

function message(text: string, created: number, type = "user"): PromptMessage {
  return { type, text, time: { created } }
}

test("extractPrompts keeps user text in API order and drops other types", () => {
  const entries = extractPrompts([
    { type: "user", text: "newest", time: { created: 3 } },
    { type: "synthetic", text: "ignored", time: { created: 2 } },
    { type: "user", text: "  ", time: { created: 1 } },
    { type: "user", text: "older", time: { created: 0 } },
  ], "ses_test")
  assert.deepEqual(entries.map((e) => e.text), ["newest", "older"])
  assert.deepEqual(entries.map((e) => e.created), [3, 0])
  assert.deepEqual(entries.map((e) => e.sessionID), ["ses_test", "ses_test"])
})

test("dedupePrompts collapses runs of consecutive duplicates", () => {
  assert.deepEqual(
    dedupePrompts([
      { sessionID: "s", text: "same", created: 2 },
      { sessionID: "s", text: "same", created: 1 },
      { sessionID: "s", text: "other", created: 0 },
    ]).map((e) => e.text),
    ["same", "other"],
  )
})

test("dedupePrompts keeps duplicates separated by another prompt", () => {
  assert.deepEqual(
    dedupePrompts([entry("a"), entry("a"), entry("b"), entry("a")]).map((e) => e.text),
    ["a", "b", "a"],
  )
})

test("previewPrompt collapses whitespace and truncates", () => {
  assert.equal(previewPrompt("a\n\n  b\tc", 4), "a b…")
  assert.equal(previewPrompt("short"), "short")
})

test("previewPrompt uses the default length", () => {
  const long = "x".repeat(200)
  const preview = previewPrompt(long)
  assert.equal(preview.length, 80)
  assert.ok(preview.endsWith("…"))
})

test("relativeAge reports now, minutes, hours, days and an ISO date", () => {
  const now = Date.parse("2026-12-05T12:00:00.000Z")
  assert.equal(relativeAge(now, now), "now")
  assert.equal(relativeAge(now - 30_000, now), "now")
  assert.equal(relativeAge(now - 5 * 60_000, now), "5m")
  assert.equal(relativeAge(now - 3 * 3_600_000, now), "3h")
  assert.equal(relativeAge(now - 2 * 86_400_000, now), "2d")
  assert.equal(relativeAge(Date.parse("2026-11-01T00:00:00.000Z"), now), "2026-11-01")
})

test("pageFetcher asks for user messages newest first and maps the cursor", async () => {
  const calls: unknown[] = []
  const client: HistoryClient = {
    session: {
      list: async () => ({ data: [] }),
      get: async () => ({ projectID: "p" }),
      message: {
        list: async (input) => {
          calls.push(input)
          return {
            data: [
              message("new", 2),
              message("injected", 1, "synthetic"),
              message("old", 0),
            ],
            cursor: { previous: "c1" },
          }
        },
      },
    },
  }

  const page = await pageFetcher(client, "s1")(undefined)
  assert.deepEqual(calls, [
    { sessionID: "s1", limit: 100, order: "desc", type: "user", cursor: undefined },
  ])
  assert.deepEqual(page.prompts.map((p) => p.text), ["new", "old"])
  assert.equal(page.older, "c1")
})

test("PromptPager pages, appends, dedupes and reports exhaustion", async () => {
  const pages: Record<string, PromptPage> = {
    "": { prompts: [entry("a"), entry("b")], older: "c1" },
    c1: { prompts: [entry("b"), entry("c"), entry("d")] },
  }
  const calls: Array<string | undefined> = []
  const pager = new PromptPager(async (cursor) => {
    calls.push(cursor)
    return pages[cursor ?? ""]
  })

  assert.equal(pager.prompts.length, 0)
  assert.equal(pager.exhausted, false)

  await pager.ensure()
  assert.deepEqual(pager.prompts.map((p) => p.text), ["a", "b"])
  assert.equal(pager.exhausted, false)

  assert.equal(await pager.older(), true)
  assert.deepEqual(pager.prompts.map((p) => p.text), ["a", "b", "c", "d"])
  assert.equal(pager.exhausted, true)

  assert.equal(await pager.older(), false)
  assert.deepEqual(calls, [undefined, "c1"])
})

test("PromptPager.all loops until exhausted and respects the maximum", async () => {
  let page = 0
  const pager = new PromptPager(async () => {
    page += 1
    return page === 1
      ? { prompts: [entry("a"), entry("b")], older: "c1" }
      : { prompts: [entry("c"), entry("d"), entry("e")] }
  }, 3)

  const all = await pager.all()
  assert.deepEqual(all.map((p) => p.text), ["a", "b", "c"])
  assert.equal(pager.exhausted, true)
})

test("PromptPager pages past a duplicate-only boundary", async () => {
  const pages: Record<string, PromptPage> = {
    "": { prompts: [entry("same")], older: "c1" },
    c1: { prompts: [entry("same")], older: "c2" },
    c2: { prompts: [entry("other")] },
  }
  const pager = new PromptPager(async (cursor) => pages[cursor ?? ""])
  await pager.ensure()
  assert.equal(await pager.older(), true)
  assert.deepEqual(pager.prompts.map((p) => p.text), ["same", "other"])
})

test("PromptPager rejects a failed fetch and can retry", async () => {
  let attempts = 0
  const pager = new PromptPager(async () => {
    attempts += 1
    if (attempts === 1) throw new Error("boom")
    return { prompts: [entry("a")] }
  })

  await assert.rejects(() => pager.ensure(), /boom/)
  await pager.ensure()
  assert.deepEqual(pager.prompts.map((p) => p.text), ["a"])
})

test("PromptPager stops when the server repeats a cursor", async () => {
  const calls: Array<string | undefined> = []
  const pager = new PromptPager(async (cursor) => {
    calls.push(cursor)
    return { prompts: [entry("a")], older: "same" }
  })

  const all = await pager.all()
  assert.equal(all.length, 1)
  assert.equal(pager.exhausted, true)
  assert.deepEqual(calls, [undefined, "same"])
})

test("PromptPager stops at the 20-page message cap", async () => {
  let calls = 0
  const pager = new PromptPager(async () => {
    calls += 1
    return { prompts: [entry(`p${calls}`)], older: `c${calls}` }
  })

  const all = await pager.all()
  assert.equal(calls, 20)
  assert.equal(all.length, 20)
  assert.equal(pager.exhausted, true)
})

test("browse moves within the loaded prompts and restores past the newest", () => {
  const prompts = [entry("newest"), entry("middle"), entry("oldest")]
  const start = beginBrowse("draft")
  assert.deepEqual(start, { index: 0, draft: "draft" })
  assert.equal(browseEntry(start, prompts)?.text, "newest")

  const second = browseOlder(start, prompts.length)
  assert.equal(second.index, 1)
  assert.equal(browseEntry(second, prompts)?.text, "middle")

  const third = browseOlder(second, prompts.length)
  assert.equal(third.index, 2)
  assert.equal(browseEntry(third, prompts)?.text, "oldest")

  assert.equal(browseOlder(third, prompts.length).index, 2)

  assert.equal(browseNewer(start), null)
  assert.equal(browseNewer(third)?.index, 1)
  assert.equal(browseNewer(second)?.index, 0)
  assert.deepEqual(browseNewer(second), { index: 0, draft: "draft" })
})

test("fetchProjectPrompts sends the project query and puts the current session first", async () => {
  const listCalls: unknown[] = []
  const messageCalls: unknown[] = []
  const client: HistoryClient = {
    session: {
      list: async (input) => {
        listCalls.push(input)
        return {
          data: [
            { id: "s1", title: "deploy notes", time: { updated: 1 } },
            { id: "s2", title: "tunnel", time: { updated: 2 } },
          ],
        }
      },
      get: async () => ({ projectID: "p1" }),
      message: {
        list: async (input) => {
          messageCalls.push(input)
          return {
            data: [
              message(`${input.sessionID}-new`, 1),
              message(`${input.sessionID}-old`, 0),
            ],
            cursor: {},
          }
        },
      },
    },
  }

  const groups = await fetchProjectPrompts(client, "p1", "s2")
  assert.deepEqual(listCalls, [
    { project: "p1", limit: 100, order: "desc", archived: false, parentID: null },
  ])
  assert.deepEqual(groups.map((g) => g.sessionID), ["s2", "s1"])
  assert.deepEqual(groups.map((g) => g.title), ["tunnel", "deploy notes"])
  assert.deepEqual(groups[0].prompts.map((p) => p.text), ["s2-new", "s2-old"])
  assert.deepEqual(messageCalls, [
    { sessionID: "s2", limit: 100, order: "desc", type: "user" },
    { sessionID: "s1", limit: 100, order: "desc", type: "user" },
  ])
})

test("fetchProjectPrompts caps prompts at 500, drops empty groups and limits concurrency", async () => {
  const sessions = Array.from({ length: 6 }, (_, index) => ({
    id: `s${index}`,
    title: `session ${index}`,
    time: { updated: index },
  }))
  let inFlight = 0
  let peak = 0

  const client: HistoryClient = {
    session: {
      list: async () => ({ data: sessions }),
      get: async () => ({ projectID: "p1" }),
      message: {
        list: async (input) => {
          inFlight += 1
          peak = Math.max(peak, inFlight)
          await new Promise((resolve) => setTimeout(resolve, 2))
          inFlight -= 1
          if (input.sessionID === "s5") return { data: [], cursor: {} }
          return {
            data: Array.from({ length: 100 }, (_, index) =>
              message(`${input.sessionID}-${index}`, index),
            ),
            cursor: {},
          }
        },
      },
    },
  }

  const groups = await fetchProjectPrompts(client, "p1", "s0")
  const total = groups.reduce((sum, group) => sum + group.prompts.length, 0)
  assert.equal(total, 500)
  assert.equal(groups.length, 5)
  assert.ok(groups.every((group) => group.prompts.length > 0))
  assert.equal(groups[0].sessionID, "s0")
  assert.ok(peak <= 4)
})

test("fetchProjectPrompts skips a session whose message fetch fails", async () => {
  const client: HistoryClient = {
    session: {
      list: async () => ({
        data: [
          { id: "s1", title: "one", time: { updated: 2 } },
          { id: "s2", title: "two", time: { updated: 1 } },
          { id: "s3", title: "three", time: { updated: 0 } },
        ],
      }),
      get: async () => ({ projectID: "p1" }),
      message: {
        list: async (input) => {
          if (input.sessionID === "s2") throw new Error("boom")
          return {
            data: [message(`${input.sessionID}-prompt`, 0)],
            cursor: {},
          }
        },
      },
    },
  }

  const groups = await fetchProjectPrompts(client, "p1", "s1")
  assert.deepEqual(groups.map((g) => g.sessionID), ["s1", "s3"])
  assert.deepEqual(
    groups.map((g) => g.prompts.map((p) => p.text)),
    [["s1-prompt"], ["s3-prompt"]],
  )
})

test("fetchSessionProjectID reads the session's project", async () => {
  const calls: unknown[] = []
  const client: HistoryClient = {
    session: {
      list: async () => ({ data: [] }),
      get: async (input) => {
        calls.push(input)
        return { projectID: "p1" }
      },
      message: {
        list: async () => ({ data: [], cursor: {} }),
      },
    },
  }

  assert.equal(await fetchSessionProjectID(client, "s1"), "p1")
  assert.deepEqual(calls, [{ sessionID: "s1" }])
})
