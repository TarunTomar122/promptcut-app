/**
 * Whether a menu, list, popover or dialog matching `selector` is open: one drawn on the page, with a size. An empty
 * one left behind takes no keys: the chat's `@` menu keeps a 0×0 listbox in the page once it has been used, and
 * counting it would leave Esc (deselect, end the speed handles) dead in the timeline and on the stage.
 */
export function popupOpen(selector: string, root: ParentNode = document): boolean {
  for (const el of root.querySelectorAll(selector)) {
    const box = el.getBoundingClientRect();
    if (box.width > 0 && box.height > 0) return true;
  }
  return false;
}
