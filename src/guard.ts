/**
 * One-shot Enter guard for the Desktop picker.
 *
 * A host dialog's confirm keystroke can reach the composer and submit the
 * draft. The picker arms this guard before it writes and closes, so the
 * confirmation Enter cannot fall through to the composer. The listeners live
 * on `window` rather than on the picker component because closing unmounts the
 * picker immediately; the guard must outlive it. It releases itself on the
 * next Enter or after 300ms.
 */

type GuardEvent = Pick<KeyboardEvent, "key" | "preventDefault" | "stopPropagation">

let pendingGuard: (() => void) | undefined

/**
 * Swallow the next Enter, in the capture phase. One-shot, with a 300ms expiry
 * in case no Enter follows a click. Returns its own release, which is
 * idempotent.
 */
export function swallowNextEnter(): () => void {
  const handler = (event: GuardEvent) => {
    if (event.key !== "Enter") return
    event.preventDefault()
    event.stopPropagation()
    cleanup()
  }
  const cleanup = () => {
    clearTimeout(timer)
    window.removeEventListener("keydown", handler, true)
    window.removeEventListener("keyup", handler, true)
  }
  const timer = setTimeout(cleanup, 300)
  window.addEventListener("keydown", handler, true)
  window.addEventListener("keyup", handler, true)
  return cleanup
}

/** Arm the next pick's guard, releasing any guard still pending from a prior pick. */
export function armEnterGuard(): void {
  pendingGuard?.()
  pendingGuard = swallowNextEnter()
}

/** Drop the plugin's handle to the last guard without disarming it. */
export function clearPendingGuard(): void {
  pendingGuard = undefined
}
