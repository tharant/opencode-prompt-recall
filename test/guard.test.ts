import assert from "node:assert/strict"
import test from "node:test"
import { armEnterGuard, clearPendingGuard, swallowNextEnter } from "../src/guard.ts"

type GuardEvent = Pick<KeyboardEvent, "key" | "preventDefault" | "stopPropagation">
type Listener = (event: GuardEvent) => void

function installWindow() {
  const listeners = new Map<string, Set<Listener>>()
  const fake = {
    addEventListener(type: string, listener: Listener, _capture?: boolean) {
      const set = listeners.get(type) ?? new Set<Listener>()
      set.add(listener)
      listeners.set(type, set)
    },
    removeEventListener(type: string, listener: Listener, _capture?: boolean) {
      listeners.get(type)?.delete(listener)
    },
  }
  const previous = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = fake
  return {
    listeners,
    restore() {
      ;(globalThis as { window?: unknown }).window = previous
    },
  }
}

function press(key: string) {
  const state = { prevented: false, stopped: false }
  const event: GuardEvent = {
    key,
    preventDefault() {
      state.prevented = true
    },
    stopPropagation() {
      state.stopped = true
    },
  }
  return { event, state }
}

function dispatch(env: ReturnType<typeof installWindow>, type: string, event: GuardEvent) {
  for (const listener of env.listeners.get(type) ?? []) listener(event)
}

test("swallows the next Enter and releases itself", () => {
  const env = installWindow()
  try {
    const release = swallowNextEnter()
    assert.equal(env.listeners.get("keydown")?.size, 1)
    assert.equal(env.listeners.get("keyup")?.size, 1)

    const down = press("Enter")
    dispatch(env, "keydown", down.event)
    assert.equal(down.state.prevented, true)
    assert.equal(down.state.stopped, true)
    assert.equal(env.listeners.get("keydown")?.size ?? 0, 0)
    assert.equal(env.listeners.get("keyup")?.size ?? 0, 0)

    const after = press("Enter")
    dispatch(env, "keydown", after.event)
    assert.equal(after.state.prevented, false)
    release()
  } finally {
    env.restore()
  }
})

test("leaves other keys alone until Enter arrives", () => {
  const env = installWindow()
  try {
    swallowNextEnter()
    const letter = press("a")
    dispatch(env, "keydown", letter.event)
    assert.equal(letter.state.prevented, false)
    assert.equal(env.listeners.get("keydown")?.size, 1)

    const enter = press("Enter")
    dispatch(env, "keyup", enter.event)
    assert.equal(enter.state.prevented, true)
    assert.equal(env.listeners.get("keydown")?.size ?? 0, 0)
  } finally {
    env.restore()
  }
})

test("a newer guard replaces the previous one", () => {
  const env = installWindow()
  try {
    armEnterGuard()
    const first = [...(env.listeners.get("keydown") ?? [])][0]
    armEnterGuard()
    assert.equal(env.listeners.get("keydown")?.size, 1)
    const second = [...(env.listeners.get("keydown") ?? [])][0]
    assert.notEqual(first, second)
  } finally {
    env.restore()
  }
})

test("clearPendingGuard drops only the handle, not the listeners", () => {
  const env = installWindow()
  try {
    armEnterGuard()
    clearPendingGuard()
    assert.equal(env.listeners.get("keydown")?.size, 1)
    const enter = press("Enter")
    dispatch(env, "keydown", enter.event)
    assert.equal(enter.state.prevented, true)
  } finally {
    env.restore()
  }
})

test("expires after 300ms when no Enter follows", async () => {
  const env = installWindow()
  try {
    swallowNextEnter()
    assert.equal(env.listeners.get("keydown")?.size, 1)
    await new Promise((resolve) => setTimeout(resolve, 350))
    assert.equal(env.listeners.get("keydown")?.size ?? 0, 0)
    const enter = press("Enter")
    dispatch(env, "keydown", enter.event)
    assert.equal(enter.state.prevented, false)
  } finally {
    env.restore()
  }
})
