<script>
  import { viewportPopover } from "@lib/actions/viewport_popover";
  import { onDestroy } from "svelte";

  /** 表示用のキー表記（"Alt+↑"）を aria-keyshortcuts の書式（"Alt+ArrowUp"）にする。 */
  function toAriaShortcut(shortcut) {
    return shortcut.replace("↑", "ArrowUp").replace("↓", "ArrowDown").replace("Ctrl", "Control");
  }

  /**
   * @typedef {Object} Props
   * @property {any} [menuItems] 項目。`icon` は menu_icons.ts の線のアイコン、`caution` は注意の操作（アーカイブ、黄）、`danger` は元に戻せない操作（赤）
   * @property {any} [position]
   * @property {boolean} [show]
   * @property {string} [taskText]
   * @property {(item: any) => void} [onaction] - 選んだ項目（`action` とメニュー項目の中身、`text`）を受け取る
   * @property {(detail?: any) => void} [onclose]
   */

  /** @type {Props} */
  let {
    menuItems = [],
    position = { x: 0, y: 0, position: "right" },
    show = false,
    taskText = "",
    onaction,
    onclose,
  } = $props();

  let menuElement = $state();
  let listenersAttached = false;
  let focusOrigin;

  let hasCheckItems = $derived(menuItems.some((item) => item.checked !== undefined));
  let menuSideClass = $derived(
    position.position === "left" ? "menu-position-left" : "menu-position-right"
  );
  let submenuSideClass = $derived(
    position.position === "left" ? "submenu-position-left" : "submenu-position-right"
  );

  function handleOutsideEvent(event) {
    if (!show) return;
    const target = event?.target;
    if (target instanceof Node && menuElement?.contains(target)) return;
    // Ignore mousedowns on a three-dot trigger button. The button's own click
    // handler is responsible for toggling its menu, so if we closed here the
    // subsequent click would just re-open it (a "won't ever close" loop).
    if (target instanceof Element && target.closest("[data-task-menu-trigger]")) {
      return;
    }
    onclose?.();
  }

  function handleKeydown(event) {
    if (!show) return;
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      const items = [
        ...(menuElement?.querySelectorAll('[role="menuitem"]:not(:disabled)') || []),
      ].filter((item) => item.getClientRects().length);
      if (!items.length) return;
      const index = items.indexOf(document.activeElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : index < 0
              ? event.key === "ArrowUp"
                ? items.length - 1
                : 0
              : (index + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
      event.preventDefault();
      event.stopPropagation();
      items[next]?.focus();
      return;
    }
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    onclose?.();
    focusOrigin?.focus();
  }

  function handleModalOpen() {
    if (show) onclose?.();
  }

  function attachListeners() {
    if (listenersAttached || typeof document === "undefined") return;
    focusOrigin = document.activeElement;
    // Use capture-phase pointerdown/mousedown so other buttons that call
    // stopPropagation in their click handlers still close the menu before
    // they fire. pointerdown also catches disabled buttons, whose mousedown
    // event is suppressed by Chromium.
    document.addEventListener("pointerdown", handleOutsideEvent, true);
    document.addEventListener("mousedown", handleOutsideEvent, true);
    document.addEventListener("contextmenu", handleOutsideEvent, true);
    window.addEventListener("blur", handleOutsideEvent);
    window.addEventListener("keydown", handleKeydown, true);
    window.addEventListener("task-manage:modal-open", handleModalOpen);
    listenersAttached = true;
  }

  function detachListeners() {
    if (!listenersAttached || typeof document === "undefined") return;
    document.removeEventListener("pointerdown", handleOutsideEvent, true);
    document.removeEventListener("mousedown", handleOutsideEvent, true);
    document.removeEventListener("contextmenu", handleOutsideEvent, true);
    window.removeEventListener("blur", handleOutsideEvent);
    window.removeEventListener("keydown", handleKeydown, true);
    window.removeEventListener("task-manage:modal-open", handleModalOpen);
    listenersAttached = false;
  }

  $effect.pre(() => {
    if (show) {
      attachListeners();
    } else {
      detachListeners();
    }
  });

  onDestroy(() => {
    detachListeners();
  });

  function triggerAction(item, event) {
    event.preventDefault();
    event.stopPropagation();

    if (item.disabled || item.children?.length) {
      return;
    }

    onaction?.({
      ...item,
      text: taskText,
    });
    onclose?.();
  }

  function portal(node) {
    document.body.appendChild(node);

    return {
      destroy() {
        if (node.parentNode) {
          node.parentNode.removeChild(node);
        }
      },
    };
  }
</script>

{#if show}
  <div
    bind:this={menuElement}
    id="task-menu"
    class={menuSideClass}
    use:portal
    use:viewportPopover
    style:top={`${position.y}px`}
    style:left={position.position === "right" ? `${position.x}px` : undefined}
    style:right={position.position === "left" ? `calc(100vw - ${position.x}px)` : undefined}
  >
    <ul class="task-menu" role="menu" aria-label="ノードの操作">
      {#each menuItems as item}
        {#if item.type === "separator"}
          <li class="menu-separator" role="separator" aria-hidden="true"></li>
        {:else}
          <!-- role="menu" が直接所有できるのは menuitem / menuitemcheckbox /
               menuitemradio / group / separator だけ。role のない li を挟むと
               所有関係が切れ、支援技術への項目数の伝達が壊れるので
               role="none" で li を意味の無い容器にする。 -->
          <li class="menu-item-shell" role="none">
            <button
              class="task-menu-item"
              class:disabled={item.disabled}
              class:danger={item.danger}
              class:caution={item.caution}
              class:has-children={item.children?.length > 0}
              disabled={item.disabled}
              role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
              aria-checked={item.checked === undefined ? undefined : item.checked}
              aria-disabled={item.disabled ? "true" : undefined}
              title={item.disabled && item.disabledReason ? item.disabledReason : undefined}
              aria-keyshortcuts={item.shortcut ? toAriaShortcut(item.shortcut) : undefined}
              onclick={(event) => triggerAction(item, event)}
            >
              <span class="menu-item-content">
                {#if hasCheckItems && item.checked === undefined}
                  <!-- チェック付きの項目と文字の開始位置を揃える（揃えないと、
                       チェック付きの項目だけが字下げされて見える）。 -->
                  <span class="menu-check" aria-hidden="true"></span>
                {/if}
                {#if item.checked !== undefined}
                  <!-- aria-checked と対になる視覚的な状態表示。これが無いと
                       目で見たときに現在どちらの状態か分からなかった。 -->
                  <span class="menu-check" aria-hidden="true">{item.checked ? "✓" : ""}</span>
                {/if}
                {#if item.icon}
                  <svg
                    viewBox={item.icon.viewBox}
                    xmlns="http://www.w3.org/2000/svg"
                    class="menu-icon"
                  >
                    <path d={item.icon.path}></path>
                  </svg>
                {/if}
                <span class="menu-label">{item.title}</span>
              </span>
              {#if item.shortcut}
                <!-- 名前（読み上げ・テストの照合）に混ぜないよう隠し、キーは
                     aria-keyshortcuts で伝える。 -->
                <kbd class="menu-shortcut" aria-hidden="true">{item.shortcut}</kbd>
              {/if}
              {#if item.children?.length}
                <span class="submenu-arrow">›</span>
              {/if}
            </button>

            {#if item.children?.length}
              <div class={`submenu ${submenuSideClass}`}>
                <ul class="task-menu" role="menu">
                  {#each item.children as child}
                    <li class="menu-item-shell" role="none">
                      <button
                        class="task-menu-item"
                        role={child.checked === undefined ? "menuitem" : "menuitemcheckbox"}
                        aria-checked={child.checked === undefined ? undefined : child.checked}
                        onclick={(event) => triggerAction(child, event)}
                      >
                        <span class="menu-item-content">
                          {#if child.icon}
                            <svg
                              viewBox={child.icon.viewBox}
                              xmlns="http://www.w3.org/2000/svg"
                              class="menu-icon"
                            >
                              <path d={child.icon.path}></path>
                            </svg>
                          {/if}
                          <span class="menu-label">{child.title}</span>
                        </span>
                      </button>
                    </li>
                  {/each}
                </ul>
              </div>
            {/if}
          </li>
        {/if}
      {/each}
    </ul>
  </div>
{/if}

<style>
  #task-menu {
    position: fixed;
    /* Context menus sit above the main app but below every modal layer. */
    z-index: 90000;
  }

  .task-menu {
    background: var(--theme-color-Main-main);
    border-radius: var(--shape-sm);
    box-shadow: var(--shadow-popover);
    white-space: nowrap;
    margin: 0;
    padding: 4px 0;
    list-style: none;
    min-width: 10.5rem;
    display: flex;
    flex-direction: column;
    /* 低い窓では項目が入りきらないので、窓の高さで止めて中をスクロールする（端で切れない）。 */
    box-sizing: border-box;
    max-height: calc(100vh - 2 * var(--sp2));
    overflow-y: auto;
  }

  .menu-item-shell {
    position: relative;
    margin: 0;
    padding: 0;
    width: 100%;
    display: block;
  }

  .task-menu-item {
    width: 100%;
    text-align: left;
    padding: var(--sp2) var(--sp3);
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-radius: 0;
    color: var(--theme-color-Sub-light);
    font-size: var(--font-body-sm);
    margin: 0;
    background: transparent;
    border: none;
    cursor: pointer;
    gap: var(--sp3);
  }

  .task-menu-item:hover:not(.disabled),
  .menu-item-shell:hover > .task-menu-item:not(.disabled) {
    background-color: var(--theme-color-Primary-dark);
  }

  .task-menu-item.disabled {
    opacity: 0.45;
    cursor: default;
  }

  .menu-item-content {
    display: flex;
    align-items: center;
    min-width: 0;
    gap: var(--sp2);
  }

  .menu-shortcut {
    margin-left: auto;
    padding-left: var(--sp3);
    font-family: inherit;
    font-size: var(--font-label-sm);
    color: color-mix(in srgb, var(--theme-color-Sub-main) 60%, transparent);
    white-space: nowrap;
  }
  .menu-label {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* 視覚的にも現在の状態が分かるチェック。aria-checked と対で出す。 */
  .menu-check {
    display: inline-flex;
    justify-content: center;
    flex: 0 0 1em;
    width: 1em;
    color: var(--accent-fg);
    font-weight: 700;
  }

  /* 線のアイコン（menu_icons.ts）。塗らずに 2px の線で描き、文字と同じ色にする。 */
  .menu-icon {
    width: 1rem;
    height: 1rem;
    flex-shrink: 0;
    fill: none;
    stroke: currentcolor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  /* 注意の操作（アーカイブ: 消えるが戻せる）は黄、元に戻せない操作（完全に削除）は赤（決まり C）。 */
  .task-menu-item.caution {
    color: var(--theme-color-Warning-text);
  }
  .task-menu-item.danger {
    color: var(--theme-color-Error-text);
  }

  .submenu-arrow {
    font-size: 0.75rem;
    line-height: 1;
    flex-shrink: 0;
  }

  .submenu {
    position: absolute;
    top: 0;
    display: none;
    padding-inline: 0.2625rem;
  }

  .submenu-position-right {
    left: 100%;
  }

  .submenu-position-left {
    right: 100%;
  }

  .menu-item-shell:hover > .submenu {
    display: block;
  }

  .menu-separator {
    height: 1px;
    margin: 4px 0;
    padding: 0;
    background-color: color-mix(in srgb, var(--theme-color-Sub-light) 22%, transparent);
    list-style: none;
    pointer-events: none;
  }
</style>
