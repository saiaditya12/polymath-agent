import { ensureQuestion } from "./extraction.js";
const normalize = (s) => s.replace(/\r\n/g, "\n");
export async function readEditor(page) {
  const editor = page.locator('.monaco-editor [aria-label="Editor content"]');
  if ((await editor.count()) !== 1)
    throw Error("Expected one verified Monaco editor.");
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+a");
  // EditContext is the browser's public input API, not Monaco/application state.
  // Selecting the complete document synchronizes Monaco's entire selection into it.
  const selected = await editor.evaluate((e) => {
    const c = e.editContext;
    return c
      ? { text: c.text, start: c.selectionStart, end: c.selectionEnd }
      : null;
  });
  if (
    !selected ||
    selected.start < 0 ||
    selected.end < selected.start ||
    selected.end > selected.text.length
  )
    throw Error(
      "Cannot verify complete editor selection using native EditContext: " +
        JSON.stringify(selected),
    );
  // EditContext may include context beyond the selection; Ctrl+A selects the
  // document, so only the selected span is the complete editor value.
  return normalize(selected.text.slice(selected.start, selected.end));
}
async function typeExact(page, code) {
  await readEditor(page);
  await page.keyboard.press("Backspace");
  const lines = normalize(code).split("\n");
  let prefix = "";
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]) await page.keyboard.insertText(lines[i]);
    prefix += lines[i];
    if (i < lines.length - 1) {
      await page.keyboard.insertText("\n");
      prefix += "\n";
      const current = await readEditor(page);
      if (
        !current.startsWith(prefix) ||
        !/^[ \t\n}\])]*$/.test(current.slice(prefix.length))
      )
        throw Error(
          "Unexpected editor transformation during keyboard input: " +
            JSON.stringify({ current, prefix }),
        );
      // Remove editor-added indentation/closing brackets after our prefix using
      // normal selection and deletion. The source's own brackets come later.
      await page.keyboard.press("ControlOrMeta+End");
      for (let k = prefix.length; k < current.length; k++)
        await page.keyboard.press("Shift+ArrowLeft");
      if (current.length > prefix.length)
        await page.keyboard.press("Backspace");
    }
  }
  if ((await readEditor(page)) !== normalize(code))
    throw Error("Full editor verification failed.");
}
export async function writeEditor(page, q, code) {
  await ensureQuestion(page, q);
  const previous = await readEditor(page);
  if (previous === normalize(code)) return previous;
  try {
    await typeExact(page, code);
  } catch (error) {
    try {
      await typeExact(page, previous);
    } catch {
      throw Error(
        "Editor verification and rollback failed; inspect the editor before resuming. " +
          error.message,
      );
    }
    throw Error(error.message + " Original text restored.");
  }
  await ensureQuestion(page, q);
  return previous;
}
