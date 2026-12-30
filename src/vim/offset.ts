import type { TextareaRenderable } from "@opentui/core"

// OpenTUI counts offsets in terminal cells, while the motions index the prompt
// text. The two differ for wide characters, combining marks and tabs.

const originals = new WeakMap<TextareaRenderable, TextareaRenderable>()
const wrappers = new WeakMap<TextareaRenderable, TextareaRenderable>()
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })
const GRAPHEME_WINDOW = 64

function sameUnits(text: string) {
  return /^[\n\x20-\x7e]*$/.test(text)
}

export function graphemes(text: string) {
  return Array.from(segmenter.segment(text), (item) => item.segment)
}

export function nextOffset(text: string, offset: number) {
  const first = graphemes(text.slice(offset, offset + GRAPHEME_WINDOW))[0]
  return offset + (first?.length ?? 1)
}

export function previousOffset(text: string, offset: number) {
  const last = graphemes(text.slice(Math.max(0, offset - GRAPHEME_WINDOW), offset)).at(-1)
  return offset - (last?.length ?? 0)
}

// An offset inside a character maps to the start of that character.
function toCells(textarea: TextareaRenderable, offset: number) {
  const text = textarea.plainText
  if (sameUnits(text)) return offset
  const before = text.slice(0, Math.max(0, offset))
  const lineStart = before.lastIndexOf("\n") + 1
  const start = textarea.editBuffer.getLineStartOffset(before.split("\n").length - 1)
  const fits = (cells: number) =>
    textarea.editBuffer.offsetToPosition(start + cells) !== null &&
    textarea.getTextRange(start, start + cells).length <= before.length - lineStart

  let step = 1
  while (fits(step)) step *= 2
  let cells = 0
  for (; step >= 1; step /= 2) if (fits(cells + step)) cells += step
  return start + cells
}

function toText(textarea: TextareaRenderable, cells: number) {
  const text = textarea.plainText
  if (sameUnits(text)) return cells
  const offset = textarea.getTextRange(0, cells).length
  return toCells(textarea, offset) > cells ? previousOffset(text, offset) : offset
}

export function originalTextarea(textarea: TextareaRenderable) {
  return originals.get(textarea) ?? textarea
}

export function cellColumn(textarea: TextareaRenderable, lineStart: number, offset: number) {
  const original = originalTextarea(textarea)
  return toCells(original, offset) - toCells(original, lineStart)
}

export function offsetAtCellColumn(textarea: TextareaRenderable, lineStart: number, column: number) {
  const original = originalTextarea(textarea)
  return toText(original, toCells(original, lineStart) + column)
}

function override<T extends object>(target: T, properties: PropertyDescriptorMap): T {
  return new Proxy(target, {
    get(_, key) {
      const own = Object.hasOwn(properties, key) ? properties[key as string] : undefined
      if (own?.get) return own.get()
      const value = Reflect.get(target, key, target)
      if (typeof value !== "function") return value
      return own?.value ?? value.bind(target)
    },
    set(_, key, value) {
      const own = Object.hasOwn(properties, key) ? properties[key as string] : undefined
      if (own?.set) own.set(value)
      else return Reflect.set(target, key, value, target)
      return true
    },
  })
}

// The same textarea, with the offsets used by the motions given as `plainText` indexes.
export function withTextOffsets(textarea: TextareaRenderable): TextareaRenderable {
  if (originals.has(textarea)) return textarea
  const existing = wrappers.get(textarea)
  if (existing) return existing

  const cells = (offset: number) => toCells(textarea, offset)
  const text = (offset: number) => toText(textarea, offset)

  const wrapper = override(textarea, {
    cursorOffset: {
      get: () => text(textarea.cursorOffset),
      set: (offset: number) => (textarea.cursorOffset = cells(offset)),
    },
    editBuffer: {
      get: () =>
        override(textarea.editBuffer, {
          offsetToPosition: { value: (offset: number) => textarea.editBuffer.offsetToPosition(cells(offset)) },
        }),
    },
    editorView: {
      get: () => {
        const view = textarea.editorView
        return override(view, {
          setCursorByOffset: { value: (offset: number) => view.setCursorByOffset(cells(offset)) },
          getVisualCursor: {
            value: () => {
              const cursor = view.getVisualCursor()
              return { ...cursor, offset: text(cursor.offset) }
            },
          },
          getSelection: {
            value: () => {
              const selection = view.getSelection()
              return selection && { start: text(selection.start), end: text(selection.end) }
            },
          },
          setSelection: {
            value: (start: number, end: number, ...colors: [TextareaRenderable["selectionBg"]?, TextareaRenderable["selectionFg"]?]) =>
              view.setSelection(cells(start), cells(end), ...colors),
          },
        })
      },
    },
  })
  originals.set(wrapper, textarea)
  wrappers.set(textarea, wrapper)
  return wrapper
}
