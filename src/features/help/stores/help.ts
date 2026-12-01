import { writable } from "svelte/store";
import type { HelpSectionId } from "@features/help/content";

/** ヘルプのダイアログ。開いているか、どの章を出すか。 */
export const help_view = writable<{ open: boolean; section: HelpSectionId }>({
  open: false,
  section: "start",
});

/** ヘルプを開く（章を指定すればその章。無ければ前に見ていた章）。 */
export function openHelp(section?: HelpSectionId) {
  help_view.update((state) => ({ open: true, section: section ?? state.section }));
}

export function closeHelp() {
  help_view.update((state) => ({ ...state, open: false }));
}
