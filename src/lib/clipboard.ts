/**
 * Puts text on the clipboard. Call it straight from a click or key press: Safari only allows a write
 * during one. Where the Clipboard API is missing or refuses (a page served over plain http, an older
 * browser), a hidden text field is copied instead. Resolves false when nothing was copied.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (clipboard?.writeText) {
      await clipboard.writeText(text);
      return true;
    }
  } catch {
    // Even reading navigator.clipboard can throw in a restricted browser.
  }
  return copyWithTextArea(text);
}

function copyWithTextArea(text: string): boolean {
  if (typeof document === "undefined") return false;
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.setAttribute("aria-hidden", "true");
  area.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
  try {
    // A modal can prevent a field outside it from taking focus.
    (focused?.closest('[role="dialog"], dialog') ?? document.body).appendChild(area);
    area.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    if (focused?.isConnected) focused.focus({ preventScroll: true });
  }
}
