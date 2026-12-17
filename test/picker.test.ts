import assert from "node:assert/strict"
import { test } from "node:test"

import type { PromptEntry } from "../src/history.ts"
import {
  filterRows,
  projectRows,
  rowDescription,
  rowLabel,
  sessionRows,
} from "../src/picker.ts"

function entry(text: string, created = 0): PromptEntry {
  return { sessionID: "s", text, created }
}

test("sessionRows pins the scope row", () => {
  const rows = sessionRows([entry("fix the tunnel")])
  assert.equal(rows[0].kind, "scope")
  assert.equal(rowLabel(rows[0]), "Search other sessions in this project…")
  assert.equal(rows[1].kind, "prompt")
  assert.equal(rowLabel(rows[1]), "fix the tunnel")
})

test("sessionRows shows an empty row when the session has no prompts", () => {
  const rows = sessionRows([])
  assert.deepEqual(rows.map((row) => row.kind), ["scope", "empty"])
  assert.equal(rowLabel(rows[1]), "No prompts")
})

test("projectRows pins the session scope and labels rows with their session", () => {
  const rows = projectRows([
    { sessionID: "s2", title: "tunnel", prompts: [entry("deploy staging")] },
    { sessionID: "s1", title: "deploy notes", prompts: [entry("run the tests")] },
  ])
  assert.equal(rows[0].kind, "scope")
  assert.equal(rowLabel(rows[0]), "This session only")
  assert.deepEqual(rows.slice(1).map((row) => row.kind), ["prompt", "prompt"])
})

test("projectRows shows an empty row when every group is empty", () => {
  const rows = projectRows([{ sessionID: "s2", title: "tunnel", prompts: [] }])
  assert.deepEqual(rows.map((row) => row.kind), ["scope", "empty"])
})

test("filterRows keeps scope rows and matches text or session title", () => {
  const rows = projectRows([
    { sessionID: "s2", title: "tunnel", prompts: [entry("deploy staging")] },
    { sessionID: "s1", title: "deploy notes", prompts: [entry("run the tests")] },
  ])
  assert.deepEqual(filterRows(rows, "deploy").map(rowLabel), [
    "This session only",
    "deploy staging",
    "run the tests",
  ])
})

test("filterRows is case-insensitive and preserves order for an empty query", () => {
  const rows = sessionRows([entry("Deploy Staging"), entry("run the tests")])
  assert.deepEqual(filterRows(rows, "DEPLOY").map(rowLabel), [
    "Search other sessions in this project…",
    "Deploy Staging",
  ])
  assert.deepEqual(filterRows(rows, "").map(rowLabel), rows.map(rowLabel))
  assert.deepEqual(filterRows(rows, "   ").map(rowLabel), rows.map(rowLabel))
})

test("filterRows keeps the empty row", () => {
  const rows = sessionRows([])
  assert.deepEqual(filterRows(rows, "anything").map(rowLabel), [
    "Search other sessions in this project…",
    "No prompts",
  ])
})

test("rowDescription includes the age and, for project rows, the session title", () => {
  const now = Date.now()
  const sessionRow = { kind: "prompt", prompt: entry("x", now - 5 * 60_000) } as const
  assert.equal(rowDescription(sessionRow), "5m")

  const projectRow = {
    kind: "prompt",
    prompt: entry("x", now - 5 * 60_000),
    sessionTitle: "deploy notes",
  } as const
  assert.ok(rowDescription(projectRow).startsWith("5m"))
  assert.ok(rowDescription(projectRow).includes("deploy notes"))

  assert.equal(rowDescription({ kind: "scope", scope: "session" }), "")
  assert.equal(rowDescription({ kind: "empty", message: "No prompts" }), "")
})
