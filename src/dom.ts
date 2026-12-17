/**
 * Desktop caret helper. The Desktop composer exposes no cursor API, so Up/Down
 * ask the DOM whether the caret sits at a boundary of the focused
 * contenteditable. `setText` always leaves the caret at the end, so a browsed
 * prompt is immediately at a boundary.
 */

/** The composer's editor element, as the Desktop host marks it. */
export const COMPOSER_SELECTOR =
  '[data-component="composer-editor"][contenteditable="true"]'

/**
 * Where the caret sits inside `element`: `start` before all of its text, `end`
 * after all of it, and `middle` anywhere in between or with the selection
 * outside the element. Any non-collapsed selection is `middle` (even one that
 * starts at 0 or ends at the end of the text), so the host moves it.
 */
export function caretBoundary(element: HTMLElement): "start" | "end" | "middle" {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return "middle"
  if (!selection.isCollapsed) return "middle"
  const range = selection.getRangeAt(0)
  if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) {
    return "middle"
  }
  const before = range.cloneRange()
  before.selectNodeContents(element)
  before.setEnd(range.startContainer, range.startOffset)
  const after = range.cloneRange()
  after.selectNodeContents(element)
  after.setStart(range.endContainer, range.endOffset)
  const atStart = before.toString().length === 0
  const atEnd = after.toString().length === 0
  return atStart ? "start" : atEnd ? "end" : "middle"
}

/**
 * The boundary of the focused composer. It reads `document.activeElement` and
 * requires it to match {@link COMPOSER_SELECTOR}; focus anywhere else is
 * `middle`, so the plugin declines the key.
 */
export function focusedCaretBoundary(): "start" | "end" | "middle" {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || !active.matches(COMPOSER_SELECTOR)) {
    return "middle"
  }
  return caretBoundary(active)
}
