import { expect } from "vitest";
import { NODE_MENU_GROUPS, nodeMenuGroupsOf } from "../../src/features/tasks/utils/node_menu";

/**
 * 開いている「…」メニューが node_menu.ts の決まりどおりか確かめる。
 * - 項目はどれも知っているまとまりに入り、まとまりの順番が決まりどおり
 * - まとまりの変わり目ごとに区切りがあり、同じまとまりの中には区切りが無い
 * - アイコンがどの項目にもある
 * 戻り値は、まとまりの並び（重複を除く）。
 */
export function expectNodeMenuOrder(menu) {
  const entries = [...menu.querySelectorAll(":scope > li")];
  const titles = [];
  const separatorsBefore = [];
  let pendingSeparator = false;
  for (const li of entries) {
    if (li.getAttribute("role") === "separator") {
      pendingSeparator = true;
      continue;
    }
    const button = li.querySelector(".task-menu-item");
    titles.push(button.querySelector(".menu-label").textContent.trim());
    expect(button.querySelector(".menu-icon"), titles.at(-1)).not.toBeNull();
    separatorsBefore.push(pendingSeparator);
    pendingSeparator = false;
  }
  const groups = nodeMenuGroupsOf(titles);
  expect(
    groups.filter((group) => group === "?"),
    titles.join(" / ")
  ).toEqual([]);
  groups.forEach((group, index) => {
    if (index === 0) return;
    const previous = groups[index - 1];
    expect(
      NODE_MENU_GROUPS.indexOf(group),
      `${titles[index - 1]} → ${titles[index]}`
    ).toBeGreaterThanOrEqual(NODE_MENU_GROUPS.indexOf(previous));
    expect(separatorsBefore[index], `区切り: ${titles[index - 1]} | ${titles[index]}`).toBe(
      group !== previous
    );
  });
  return [...new Set(groups)];
}
