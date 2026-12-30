import { afterEach, describe, expect, test } from "bun:test"
import { TextareaRenderable } from "@opentui/core"
import { createTestRenderer, type TestRenderer } from "@opentui/core/testing"
import { createRoot } from "solid-js"
import { createVimHandler } from "./handler"
import { createVimState } from "./state"

const renderers: TestRenderer[] = []
const disposers: Array<() => void> = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  for (const renderer of renderers.splice(0)) renderer.destroy()
})

async function setup(text: string, width = 80) {
  const { renderer, renderOnce } = await createTestRenderer({ width, height: 8 })
  renderers.push(renderer)
  const textarea = new TextareaRenderable(renderer, { id: "wide", width, height: 6, initialValue: text })
  renderer.root.add(textarea)
  await renderOnce()

  const { handler, state } = createRoot((dispose) => {
    disposers.push(dispose)
    const state = createVimState({ enabled: () => true, initial: () => "normal" })
    const handler = createVimHandler({
      enabled: () => true,
      state,
      textarea: () => textarea,
      submit() {},
      scroll() {},
      jump() {},
    })
    return { handler, state }
  })

  function press(...names: string[]) {
    for (const name of names) {
      const handled = handler.handleKey({
        name: name.toLowerCase(),
        sequence: name === "escape" ? "\x1b" : name,
        shift: name !== name.toLowerCase(),
        preventDefault() {},
      })
      // The host types keys that insert mode leaves alone.
      if (!handled) textarea.insertText(name)
    }
  }

  // Row and display column of the cursor after each key.
  function trail(...names: string[]) {
    return names.map((name) => {
      press(name)
      return [textarea.logicalCursor.row, textarea.logicalCursor.col]
    })
  }

  return { textarea, state, press, trail }
}

describe("wide characters", () => {
  test("h and l step over one character", async () => {
    const { trail } = await setup("中文a文")
    expect(trail("l", "l", "l", "l")).toEqual([[0, 2], [0, 4], [0, 5], [0, 5]])
    expect(trail("h", "h", "h", "h")).toEqual([[0, 4], [0, 2], [0, 0], [0, 0]])
  })

  test("j and k keep the display column", async () => {
    const { trail } = await setup("中文中文\nabcdef\n文中文中\n中")
    expect(trail("l", "l", "j", "j", "j", "k", "k", "k")).toEqual([
      [0, 2], [0, 4], [1, 4], [2, 4], [3, 0], [2, 4], [1, 4], [0, 4],
    ])
    expect(trail("j", "l", "j", "k")).toEqual([[1, 4], [1, 5], [2, 4], [1, 5]])
  })

  test("line motions reach both ends of every line", async () => {
    const { trail } = await setup("中文中文\n  文中")
    expect(trail("$", "0", "j", "^", "$")).toEqual([[0, 6], [0, 0], [1, 0], [1, 2], [1, 4]])
  })

  test("A, a, I and o insert at the right place", async () => {
    const { textarea, press } = await setup("中文\n中文")
    press("A", "x", "escape", "I", "y", "escape", "l", "a", "z", "escape", "o", "w", "escape")
    expect(textarea.plainText).toBe("y中z文x\nw\n中文")
  })

  test("words, brackets and find use the character under the cursor", async () => {
    const { trail } = await setup("中文 (文中) foo")
    expect(trail("w", "%", "w", "b", "0", "e")).toEqual([[0, 5], [0, 10], [0, 12], [0, 5], [0, 0], [0, 2]])
    expect(trail("0", "f", "f").at(-1)).toEqual([0, 12])
  })

  test("edits change whole characters", async () => {
    const { textarea, state, press } = await setup("中文字\n文中")
    press("l", "x")
    expect(textarea.plainText).toBe("中字\n文中")
    expect(state.register()).toEqual({ text: "文", linewise: false })
    press("p")
    expect(textarea.plainText).toBe("中字文\n文中")
    press("h", "r", "x")
    expect(textarea.plainText).toBe("中x文\n文中")
    press("j", "d", "d")
    expect(textarea.plainText).toBe("中x文")
    press("0", "l", "D")
    expect(textarea.plainText).toBe("中")
  })

  test("visual selection covers whole characters", async () => {
    const { textarea, state, press } = await setup("中文字中")
    press("l", "v", "l")
    expect(textarea.getSelectedText()).toBe("文字")
    press("d")
    expect(textarea.plainText).toBe("中中")
    expect(state.register()).toEqual({ text: "文字", linewise: false })
  })

  test("undo and dot repeat restore the text and cursor", async () => {
    const { textarea, press } = await setup("中文\n中文")
    press("A", "字", "escape", "j", ".")
    expect(textarea.plainText).toBe("中文字\n中文字")
    press("u")
    expect(textarea.plainText).toBe("中文字\n中文")
    press("u")
    expect(textarea.plainText).toBe("中文\n中文")
    expect(textarea.cursorOffset).toBe(0)
  })

  test("display-line motions stop at the wrapped row", async () => {
    const { textarea, trail } = await setup("中文中文中文中文", 8)
    expect(trail("l", "g", "$").at(-1)).toEqual([0, 6])
    expect(trail("g", "j", "g", "0").at(-1)).toEqual([0, 8])
    expect(textarea.visualCursor.visualRow).toBe(1)
  })

  test("emoji, combining marks and tabs count as one character", async () => {
    const { textarea, state, trail, press } = await setup("a😀e\u0301\tb👨‍👩‍👧")
    const columns = trail("l", "l", "l", "l", "l", "l").map(([, column]) => column)
    expect(columns).toEqual([1, 3, 4, 6, 7, 7])
    press("x")
    expect(state.register()).toEqual({ text: "👨‍👩‍👧", linewise: false })
    press("0", "l", "x")
    expect(state.register()).toEqual({ text: "😀", linewise: false })
    expect(textarea.plainText).toBe("ae\u0301\tb")
  })

  test("g$ stays on a trailing emoji", async () => {
    const { trail } = await setup("中😀")
    expect(trail("g", "$").at(-1)).toEqual([0, 2])
  })

  test("word motions do not stop on a combining mark", async () => {
    const { trail } = await setup("e\u0301te\u0301 mot")
    expect(trail("w", "b", "e", "e")).toEqual([[0, 4], [0, 0], [0, 2], [0, 6]])
  })
})
