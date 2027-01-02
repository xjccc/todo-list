// A modal makes the native title strip inaccessible to the underlying header.
// Only the top strip and dialog headings can move the window, never form controls.
export function isDialogDragTarget(target: Element, clientY: number): boolean {
  const dialog = target.closest("dialog[open]");
  if (!dialog || target.closest("button, input, select, textarea, label, a, [contenteditable]")) return false;
  // A click on the backdrop of the effect picker dismisses it. Leave that gesture alone.
  if (target === dialog) return clientY < 32 && dialog.hasAttribute("aria-labelledby");
  if (target.closest("dialog > header, dialog > form > header, dialog > div > header")) return true;
  const heading = target.closest("h2, h3, strong");
  return !!heading?.id && heading.id === dialog.getAttribute("aria-labelledby");
}
