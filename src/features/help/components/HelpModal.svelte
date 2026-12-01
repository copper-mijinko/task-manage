<script>
  import Modal from "@lib/primitives/Modal.svelte";
  import HelpItems from "@features/help/components/HelpItems.svelte";
  import { HELP_SECTIONS, helpSection, shortcutGroups } from "@features/help/content";
  import { closeHelp, help_view } from "@features/help/stores/help";

  /**
   * ヘルプ（使い方）。左に章、右に中身。サイドバーの「ヘルプ」・F1・各ペインの「?」の
   * 「ヘルプで詳しく」から開く。中身は `@features/help/content` の 1 か所から出す。
   */
  let section = $derived(helpSection($help_view.section));
  let groups = $derived(section.id === "shortcuts" ? shortcutGroups() : section.groups);
  let detail = $state();
  // 章を変えたら、中身の先頭から読む。
  $effect(() => {
    void $help_view.section;
    if (detail) detail.scrollTop = 0;
  });
  function select(id) {
    help_view.update((state) => ({ ...state, section: id }));
  }
</script>

<Modal show={$help_view.open} toggle={closeHelp} width="80%" height="80%" label="ヘルプ">
  <div class="Container">
    <header class="Header">
      <h2 class="Title">ヘルプ</h2>
      <button type="button" class="CloseBtn" onclick={closeHelp} aria-label="閉じる">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M6 6L18 18M18 6L6 18"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            fill="none"
          />
        </svg>
      </button>
    </header>
    <div class="Body">
      <nav class="Sidebar" aria-label="ヘルプの章">
        <ul class="SectionList">
          {#each HELP_SECTIONS as item (item.id)}
            <li>
              <button
                type="button"
                class="SectionRow"
                class:Selected={item.id === section.id}
                aria-current={item.id === section.id ? "page" : undefined}
                onclick={() => select(item.id)}>{item.title}</button
              >
            </li>
          {/each}
        </ul>
      </nav>
      <section class="Detail" aria-labelledby="help-section-title" bind:this={detail}>
        <h3 class="DetailTitle" id="help-section-title">{section.title}</h3>
        {#each section.intro ?? [] as paragraph, index (index)}
          <p class="Intro">{paragraph}</p>
        {/each}
        {#each groups as group, index (index)}
          <section class="Group">
            {#if group.title}<h4 class="GroupTitle">{group.title}</h4>{/if}
            <HelpItems items={group.items} />
          </section>
        {/each}
      </section>
    </div>
  </div>
</Modal>

<style>
  .Container {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    overflow: hidden;
    border-radius: var(--shape-md);
    background-color: var(--theme-color-Main-light);
  }
  .Header {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    gap: var(--sp2);
    padding: var(--sp3) var(--sp4);
    border-bottom: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 20%, transparent);
    background-color: var(--theme-color-Main-main);
  }
  .Title {
    flex: 1 1 auto;
    margin: 0;
    color: var(--theme-color-Sub-main);
    font-size: var(--font-title-md);
    font-weight: 600;
  }
  .CloseBtn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.3125rem;
    height: 1.3125rem;
    margin: 0;
    padding: 0;
    border: none;
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--theme-color-Sub-main);
    cursor: pointer;
  }
  .CloseBtn:hover {
    background-color: color-mix(in srgb, var(--theme-color-Sub-main) 12%, transparent);
  }
  .CloseBtn:focus-visible,
  .SectionRow:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .CloseBtn svg {
    width: 0.825rem;
    height: 0.825rem;
  }
  .Body {
    display: flex;
    flex: 1 1 auto;
    min-height: 0;
  }
  .Sidebar {
    flex: 0 0 12rem;
    min-width: 0;
    padding: var(--sp2) 0;
    overflow-y: auto;
    border-right: 1px solid color-mix(in srgb, var(--theme-color-Sub-main) 18%, transparent);
    background-color: var(--theme-color-Main-main);
  }
  .SectionList {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .SectionRow {
    width: 100%;
    padding: var(--sp2) var(--sp3);
    border: none;
    border-left: 3px solid transparent;
    background: transparent;
    color: var(--theme-color-Sub-light);
    font: inherit;
    font-size: var(--font-body-md);
    text-align: left;
    cursor: pointer;
  }
  .SectionRow:hover {
    background-color: color-mix(in srgb, var(--theme-color-Sub-main) 8%, transparent);
  }
  .SectionRow.Selected {
    border-left-color: var(--theme-color-Primary-main);
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 12%, transparent);
  }
  .Detail {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    gap: var(--sp3);
    min-width: 0;
    padding: var(--sp4);
    overflow-y: auto;
    font-size: var(--font-body-sm);
  }
  .DetailTitle {
    margin: 0;
    color: var(--theme-color-Sub-light);
    font-size: var(--font-title-md);
    font-weight: 600;
  }
  .Intro {
    margin: 0;
    color: var(--fg-muted);
    line-height: 1.7;
  }
  .Group {
    display: flex;
    flex-direction: column;
    gap: var(--sp2);
  }
  .GroupTitle {
    margin: 0;
    padding-bottom: var(--sp1);
    border-bottom: 1px solid var(--border-muted);
    color: var(--fg-default);
    font-size: var(--font-label-md);
    font-weight: 600;
  }
</style>
