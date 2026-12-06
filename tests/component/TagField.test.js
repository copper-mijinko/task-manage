import { vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { tick } from "svelte";
import TagField from "@lib/primitives/TagField.svelte";

test("detail suggestions open on demand and do not accumulate after reopening", async () => {
  const { unmount } = render(TagField, {
    props: { tags: ["build"], suggestions: ["design"], showLabels: false },
  });
  expect(screen.queryByRole("button", { name: "タグ design を追加" })).toBeNull();
  const input = screen.getByRole("textbox");
  await fireEvent.focus(input);
  expect(screen.getAllByRole("button", { name: "タグ design を追加" })).toHaveLength(1);
  await fireEvent.keyDown(document, { key: "Escape" });
  await tick();
  expect(screen.queryByRole("button", { name: "タグ design を追加" })).toBeNull();
  await fireEvent.focus(input);
  expect(screen.getAllByRole("button", { name: "タグ design を追加" })).toHaveLength(1);
  await unmount();
  expect(screen.queryByRole("button", { name: "タグ design を追加" })).toBeNull();
});

// Esc は打ちかけのタグを捨てる（欄から出たときに足さない）。
test("Esc drops a half-typed tag instead of adding it on blur", async () => {
  const onchange = vi.fn();
  render(TagField, { props: { tags: [], suggestions: [], showLabels: false, onchange } });
  const input = screen.getByRole("textbox");
  await fireEvent.input(input, { target: { value: "half" } });
  await fireEvent.keyDown(input, { key: "Escape" });
  await fireEvent.blur(input);
  expect(input).toHaveValue("");
  expect(onchange).not.toHaveBeenCalled();
});

// タグの × を押しても、フォーカスは入力欄に残る（ボタンが消えてページの外へ落ちない）。
test("removing a tag keeps the focus in the input", async () => {
  const onchange = vi.fn();
  render(TagField, { props: { tags: ["a", "b"], showLabels: false, onchange } });
  await fireEvent.click(screen.getByRole("button", { name: "タグ a を外す" }));
  expect(onchange).toHaveBeenCalledWith({ tags: ["b"] });
  expect(screen.getByRole("textbox")).toHaveFocus();
});
