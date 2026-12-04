<script module>
  let dragged_id; // Project ID being dragged
  let dragged_section; // Sidebar project section being dragged
</script>

<script>
  import { userErrorMessage } from "@lib/utils/error_messages";
  import {
    workspaceApplication,
    workspaceNavigation,
  } from "@features/workspace/application/workspace";
  import { onDestroy, tick } from "svelte";
  import { inbox_count } from "@features/inbox/stores/inbox";
  import { slide } from "svelte/transition";
  import TaskMenu from "@features/tasks/components/TaskMenu.svelte";
  let projectMenu = $state(null);
  let projectMenuPosition = $state({ x: 0, y: 0, position: "right" });
  let projectMenuTrigger;
  function openProjectMenu(event, project, section) {
    event.stopPropagation();
    projectMenuTrigger = event.currentTarget;
    const box = projectMenuTrigger.getBoundingClientRect();
    projectMenuPosition = { x: box.left, y: box.bottom, position: "right" };
    projectMenu = { project, section };
  }
  function closeProjectMenu() {
    projectMenu = null;
    projectMenuTrigger?.focus();
  }
  function moveProjectFromMenu(delta) {
    const { project, section } = projectMenu;
    const projects = [...getProjectsForSection()];
    const index = projects.findIndex((p) => getProjectId(p) === getProjectId(project));
    if (index < 0 || index + delta < 0 || index + delta >= projects.length) return;
    projects.splice(index, 1);
    projects.splice(index + delta, 0, project);
    saveProjectOrder(section, projects);
  }
  /**
   * サイドバーでプロジェクトの名前を変える。以前はプロジェクトを開いて先頭行の
   * 名前を直すしかなかった。Enter か欄を離れると確定、Esc で取り消し。
   */
  let renamingProjectId = $state(null);
  let renameDraft = $state("");
  async function startProjectRename(project) {
    renamingProjectId = project.rootId;
    renameDraft = project.name ?? "";
    await tick();
    const input = document.querySelector(".ProjectRenameInput");
    if (input instanceof HTMLInputElement) {
      input.focus();
      input.select();
    }
  }
  async function finishProjectRename(commit) {
    const id = renamingProjectId;
    if (!id) return;
    renamingProjectId = null;
    const name = renameDraft.trim();
    const current = workspaceProjects.find((project) => project.rootId === id)?.name ?? "";
    if (commit && name && name !== current) {
      try {
        await workspaceApplication.renameScope($workspace_store.activeWorkspacePath, id, name);
      } catch (error) {
        project_add_error = userErrorMessage(error);
      }
    }
    await tick();
    const button = document.querySelector(
      `.MenuRow[data-id="${CSS.escape(id)}"] .ProjectSelectButton`
    );
    if (button instanceof HTMLElement) button.focus();
  }

  function deleteProjectFromMenu() {
    workspace_delete_target = projectMenu.project;
    show_workspace_delete = true;
  }
  import IconButton from "@lib/primitives/IconButton.svelte";
  import Dialog from "@lib/primitives/Dialog.svelte";
  import WorkspaceSetup from "@features/workspace/components/WorkspaceSetup.svelte";
  import { ripple, tooltip } from "@lib/actions";
  import { selected_type, selected_id, sidebarCollapsed } from "@stores";
  import { openHelp } from "@features/help/stores/help";
  import { workspace_store } from "@features/workspace/stores/workspace";
  import {
    loadSavedSearches,
    removeSavedSearch,
    saved_searches,
  } from "@features/search/stores/saved_searches";
  import { openSearchView } from "@features/search/stores/search";

  loadSavedSearches();
  import { pending_rename_id, showWorkspaceSetup } from "@stores/ui";
  import { markJustCreated } from "@features/workspace/application/treegrid";
  import { openWorkspace } from "@features/workspace/application/open_workspace";

  function selectWorkspaceProject(proj) {
    $selected_type = "WorkspaceProject";
    $selected_id = proj.rootId;
    $sidebarCollapsed = true;
  }

  async function addWorkspaceProject(e) {
    e.stopPropagation();
    workspaceProjectsExpanded = true;
    try {
      const previous = { type: $selected_type, id: $selected_id };
      const result = await workspaceApplication.createScope(
        $workspace_store.activeWorkspacePath,
        "新しいプロジェクト"
      );
      const projectId = result.selectedNodeIds[0];
      $selected_type = "WorkspaceProject";
      $selected_id = projectId;
      $sidebarCollapsed = true;
      // 開いたプロジェクトの先頭行（プロジェクト自身）をそのまま名前入力にする。
      // 以前は「新しいプロジェクト」のまま開くだけで、フォーカスも失っていた。
      // Esc で取り消したら、作成ごと取り消して元の画面へ戻る。
      markJustCreated({
        id: projectId,
        revision: result.graph?.revision,
        onCancel: () => {
          $selected_type = previous.type;
          $selected_id = previous.id;
        },
      });
      pending_rename_id.set(projectId);
    } catch (e) {
      project_add_error = userErrorMessage(e);
    }
  }

  let workspace_delete_target = $state(null);
  let show_workspace_delete = $state(false);
  const toggle_workspace_delete = () => {
    show_workspace_delete = !show_workspace_delete;
  };
  const callback_workspace_delete = async () => {
    if (!workspace_delete_target) return;
    const target = workspace_delete_target;
    await workspaceApplication.removeScope($workspace_store.activeWorkspacePath, target.rootId);
    if ($selected_type === "WorkspaceProject" && $selected_id === target.rootId) {
      $selected_id = $workspaceNavigation?.rootId;
    }
    workspace_delete_target = null;
  };

  let workspace_open_error = $state("");
  let project_add_error = $state("");
  let workspace_open_error_timer;
  let workspaceProjectsExpanded = $state(true);

  async function handleOpenActiveWorkspace(e) {
    e.stopPropagation();
    workspace_open_error = "";
    const result = await workspace_store.openActiveWorkspace();
    if (!result?.success) {
      workspace_open_error = result?.error ?? "ワークスペースを開けませんでした";
      if (workspace_open_error_timer) clearTimeout(workspace_open_error_timer);
      workspace_open_error_timer = setTimeout(() => {
        workspace_open_error = "";
      }, 4000);
    }
  }

  // Drag and drop
  let dragOverTarget;
  let dragOverType;
  const reorderSections = new Set(["WorkspaceProject"]);

  function canReorderSection(section) {
    return reorderSections.has(section);
  }

  // Function to get the list of projects
  function getProjectsForSection() {
    return workspaceProjects ?? [];
  }

  function getProjectId(project) {
    return project.rootId;
  }

  function saveProjectOrder(_section, projects) {
    void workspaceApplication
      .reorderScopes($workspace_store.activeWorkspacePath, projects)
      .catch((e) => (project_add_error = userErrorMessage(e)));
  }

  // Drag start
  function dragStart(e) {
    const el = e.currentTarget;
    if (!canReorderSection(el.dataset.section)) return;

    el.classList.add("Dragging");

    const name_text = el.querySelector("span").innerText;
    const name_tag = document.createElement("div");
    name_tag.classList.add("NameTag");
    name_tag.innerText = name_text;
    document.body.appendChild(name_tag);

    const rem = parseFloat(window.getComputedStyle(document.documentElement).fontSize);
    e.dataTransfer.setDragImage(name_tag, -rem, -rem);

    dragged_id = el.dataset.id;
    dragged_section = el.dataset.section;
  }

  // Drag end
  function dragEnd(e) {
    const el = e.currentTarget;
    dragOverType = undefined;
    dragOverTarget = undefined;
    dragged_id = undefined;
    dragged_section = undefined;
    el.classList.remove("Dragging");
    const nameTag = document.querySelector(".NameTag");
    if (nameTag) nameTag.remove();
  }

  // Drag over
  function dragOver(e) {
    e.preventDefault();
    const el = e.currentTarget;

    if (!canReorderSection(el.dataset.section) || el.dataset.section !== dragged_section) return;

    // If not the dragging item itself or the currently dragged item
    if (!el.classList.contains("Dragging") && el.dataset.id !== dragged_id) {
      dragOverTarget = el;
      const rect = el.getBoundingClientRect();
      const y = e.clientY;

      if (y <= rect.top + rect.height / 2) {
        if (dragOverType !== "DragOverTop") {
          dragOverType = "DragOverTop";
          el.classList.remove("DragOverBottom");
          el.classList.add("DragOverTop");
        }
      } else if (dragOverType !== "DragOverBottom") {
        dragOverType = "DragOverBottom";
        el.classList.remove("DragOverTop");
        el.classList.add("DragOverBottom");
      }
    }
  }

  // Drag leave
  function dragLeave(e) {
    const el = e.currentTarget;
    dragOverType = undefined;
    el.classList.remove("DragOverTop");
    el.classList.remove("DragOverBottom");
  }

  // Drop
  function dragDrop(e) {
    const el = e.currentTarget;
    const section = el.dataset.section;
    if (!canReorderSection(section) || section !== dragged_section || !dragOverType) return;

    const projects = getProjectsForSection();
    const draggedIndex = projects.findIndex((p) => getProjectId(p) === dragged_id);
    const targetIndex = projects.findIndex((p) => getProjectId(p) === el.dataset.id);

    if (draggedIndex !== -1 && targetIndex !== -1) {
      // Clone the project array
      const newProjects = [...projects];

      // Remove the dragged item
      const [draggedProject] = newProjects.splice(draggedIndex, 1);

      // Calculate insertion position (before if DragOverTop, after if DragOverBottom)
      let insertAt = targetIndex;
      if (dragOverType === "DragOverBottom") {
        insertAt = targetIndex + (draggedIndex < targetIndex ? 0 : 1);
      } else {
        insertAt = targetIndex + (draggedIndex < targetIndex ? -1 : 0);
      }

      // Reinsert into the array
      newProjects.splice(Math.max(0, insertAt), 0, draggedProject);

      saveProjectOrder(section, newProjects);
    }

    // Reset
    el.classList.remove("DragOverTop");
    el.classList.remove("DragOverBottom");
    dragOverType = undefined;
    dragged_id = undefined;
    dragged_section = undefined;
  }

  // Add cleanup function to prevent duplicate event listeners
  // 行ごとにドラッグ＆ドロップを付ける action。行が増減しても each が
  // 付け外しするので、描画のたびに DOM を走査して張り直さなくてよい。
  function projectDragAndDrop(element) {
    element.setAttribute("draggable", "true");
    element.addEventListener("dragstart", dragStart);
    element.addEventListener("dragend", dragEnd);
    element.addEventListener("dragover", dragOver);
    element.addEventListener("dragleave", dragLeave);
    element.addEventListener("drop", dragDrop);
    return {
      destroy() {
        element.removeEventListener("dragstart", dragStart);
        element.removeEventListener("dragend", dragEnd);
        element.removeEventListener("dragover", dragOver);
        element.removeEventListener("dragleave", dragLeave);
        element.removeEventListener("drop", dragDrop);
      },
    };
  }

  onDestroy(() => {
    if (workspace_open_error_timer) clearTimeout(workspace_open_error_timer);
  });

  /** Inbox はプロジェクトの一覧から外し、専用の行に出す。 */
  let inboxScope = $derived(
    ($workspaceNavigation?.scopes ?? []).find(
      (scope) => scope.rootId === $workspaceNavigation?.inboxId
    )
  );
  /**
   * ナレッジの置き場所も Inbox と同じく、プロジェクトの一覧から外して専用の行に出す
   * （ワークスペースのすぐ下でなくても出す）。
   */
  let knowledgeScope = $derived.by(() => {
    const id = $workspaceNavigation?.knowledgeId;
    if (!id) return undefined;
    return { rootId: id, name: $workspaceNavigation?.names?.[id] ?? "ナレッジ" };
  });
  let workspaceProjects = $derived(
    ($workspaceNavigation?.scopes ?? []).filter(
      (scope) =>
        scope.rootId !== $workspaceNavigation?.inboxId &&
        scope.rootId !== $workspaceNavigation?.knowledgeId
    )
  );
  let activeWorkspaceName = $derived(
    $workspace_store.workspaces.find((w) => w.path === $workspace_store.activeWorkspacePath)
      ?.label ??
      $workspace_store.activeWorkspacePath?.split(/[/\\]/).pop() ??
      ""
  );
  // ワークスペースを選ぶ一覧（サイドバーのいちばん上の名前から開く）。
  let workspaceMenuOpen = $state(false);
  let workspaceMenuButton = $state();
  let workspaceMenuElement = $state();
  function menuItems() {
    return Array.from(workspaceMenuElement?.querySelectorAll("button") ?? []);
  }
  async function openWorkspaceMenu() {
    workspaceMenuOpen = true;
    await tick();
    const items = menuItems();
    (items.find((item) => item.getAttribute("aria-checked") === "true") ?? items[0])?.focus();
  }
  function closeWorkspaceMenu({ focusButton = false } = {}) {
    workspaceMenuOpen = false;
    if (focusButton) workspaceMenuButton?.focus();
  }
  function toggleWorkspaceMenu() {
    if (workspaceMenuOpen) closeWorkspaceMenu();
    else void openWorkspaceMenu();
  }
  function handleWorkspaceMenuKeydown(event) {
    const items = menuItems();
    const index = items.indexOf(document.activeElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeWorkspaceMenu({ focusButton: true });
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      items[(index + step + items.length) % items.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      (event.key === "Home" ? items[0] : items.at(-1))?.focus();
    } else if (event.key === "Tab") {
      closeWorkspaceMenu();
    }
  }
  function handleWindowPointerDown(event) {
    if (!workspaceMenuOpen) return;
    const target = event.target;
    if (workspaceMenuElement?.contains(target) || workspaceMenuButton?.contains(target)) return;
    closeWorkspaceMenu();
  }
  /** 一覧から選ぶ。開いているものなら全体を出し、ほかのものなら切り替える。 */
  async function pickWorkspace(path) {
    closeWorkspaceMenu();
    if (path === $workspace_store.activeWorkspacePath) await showWholeWorkspace();
    else {
      await openWorkspace(path);
      $sidebarCollapsed = true;
    }
  }
  /** ワークスペース全体のツリーを出す。 */
  async function showWholeWorkspace() {
    await workspaceApplication.load($workspace_store.activeWorkspacePath);
    $selected_type = "WorkspaceProject";
    $selected_id = $workspaceNavigation.rootId;
    $sidebarCollapsed = true;
  }
  let projectMenuItems = $derived(
    projectMenu
      ? [
          { title: "名前を変更", action: "rename" },
          {
            title: "上に移動",
            action: "up",
            disabled:
              getProjectsForSection().findIndex(
                (p) => getProjectId(p) === getProjectId(projectMenu.project)
              ) <= 0,
          },
          {
            title: "下に移動",
            action: "down",
            disabled: getProjectsForSection().at(-1) === projectMenu.project,
          },
          { type: "separator" },
          {
            title: "プロジェクトを削除",
            action: "remove",
            disabled: projectMenu.project.protected,
          },
        ]
      : []
  );
</script>

<WorkspaceSetup
  show={$showWorkspaceSetup}
  toggle={() => {
    $showWorkspaceSetup = !$showWorkspaceSetup;
  }}
/>

<svelte:window onpointerdown={handleWindowPointerDown} />

<div class="Container">
  <!-- 包含関係のとおりに段を付ける: ワークスペース（いちばん上）＞ Inbox・保存した検索・
       プロジェクト ＞ 各プロジェクト。Inbox もプロジェクトも、いま開いているワークスペースの
       中にある（ワークスペースをまたがない）。各段の文字は、親の段の文字と同じ位置から
       アイコンを置き、その後ろに文字を置く（--menu-pad-x / --menu-text-x を段ごとに決め直す）。 -->
  <div class="WorkspaceCaption">
    <span class="TextOverFlow">ワークスペース</span>
  </div>
  <div class="Section WorkspaceHeader">
    {#if $workspace_store.activeWorkspacePath}
      <!-- ワークスペースは開いているものだけを出す。名前を押すと、登録済みのワークスペースから
           選んで切り替える一覧を開く（開いているものを選び直すと全体を出す）。 -->
      <button
        bind:this={workspaceMenuButton}
        type="button"
        class="ItemButton WorkspacePicker"
        aria-haspopup="menu"
        aria-expanded={workspaceMenuOpen}
        aria-controls="workspace-menu"
        aria-label={"ワークスペース: " + activeWorkspaceName}
        onclick={toggleWorkspaceMenu}
        onkeydown={(event) => {
          if (event.key === "ArrowDown" && !workspaceMenuOpen) {
            event.preventDefault();
            void openWorkspaceMenu();
          }
        }}
      >
        <svg
          class="Logo PickerIcon"
          viewBox="0 0 24 24"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <path
            d="M3 7C3 5.89543 3.89543 5 5 5H9.58579C9.851 5 10.1054 5.10536 10.2929 5.29289L11.7071 6.70711C11.8946 6.89464 12.149 7 12.4142 7H19C20.1046 7 21 7.89543 21 9V17C21 18.1046 20.1046 19 19 19H5C3.89543 19 3 18.1046 3 17V7Z"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linejoin="round"
          />
        </svg>
        <span class="WorkspaceName TextOverFlow">{activeWorkspaceName}</span>
        <svg class="PickerChevron" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M6 9L12 15L18 9"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
      <button
        class="WorkspaceIconBtn"
        type="button"
        onclick={handleOpenActiveWorkspace}
        aria-label="フォルダーを開く"
        use:tooltip={{
          color: "var(--on-theme-tooltip-fg)",
          backgroundColor: "var(--on-theme-tooltip-bg)",
          content: "フォルダーを開く",
          force: true,
        }}
      >
        <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <path
            d="M3 7.5C3 6.4 3.9 5.5 5 5.5H9.4L11.2 7.3H19C20.1 7.3 21 8.2 21 9.3V10.5"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
          <path
            d="M3.4 10.5H20.6L18.8 18.5C18.6 19.4 17.8 20 16.9 20H5.5C4.6 20 3.8 19.4 3.6 18.5L2.3 12C2.1 11.2 2.7 10.5 3.4 10.5Z"
            stroke="currentColor"
            stroke-width="2"
            stroke-linejoin="round"
          />
        </svg>
      </button>
    {:else}
      <button
        type="button"
        class="ItemButton WorkspacePicker"
        onclick={() => {
          $showWorkspaceSetup = true;
        }}
      >
        <svg class="Logo PickerIcon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 5V19M5 12H19"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
          />
        </svg>
        <span class="ItemText NoWorkspaceHint TextOverFlow">ワークスペースを追加…</span>
      </button>
    {/if}
    {#if workspaceMenuOpen}
      <div
        bind:this={workspaceMenuElement}
        id="workspace-menu"
        class="WorkspaceMenu"
        role="menu"
        aria-label="ワークスペース"
        tabindex="-1"
        onkeydown={handleWorkspaceMenuKeydown}
      >
        {#each $workspace_store.workspaces as ws (ws.path)}
          <button
            type="button"
            role="menuitemradio"
            aria-checked={ws.path === $workspace_store.activeWorkspacePath}
            class="WorkspaceMenuItem"
            title={ws.path}
            onclick={() => pickWorkspace(ws.path)}
          >
            <span class="MenuCheck" aria-hidden="true"
              >{ws.path === $workspace_store.activeWorkspacePath ? "✓" : ""}</span
            >
            <span class="TextOverFlow">{ws.label}</span>
          </button>
        {/each}
        <span class="WorkspaceMenuSep" role="separator"></span>
        <button
          type="button"
          role="menuitem"
          class="WorkspaceMenuItem"
          onclick={() => {
            closeWorkspaceMenu();
            $showWorkspaceSetup = true;
          }}
        >
          <svg class="MenuCheck MenuItemIcon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M12 5V19M5 12H19"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            />
          </svg>
          <span class="TextOverFlow">追加・管理…</span>
        </button>
      </div>
    {/if}
  </div>
  <div class="WorkspaceChildren" role="group" aria-label="ワークスペースの中">
    {#if inboxScope}
      <!-- Inbox は「とりあえず入れる」専用の場所。プロジェクトと並べず、アイコンと
         未整理の件数を付けて、ワークスペースの直下に置く。 -->
      <div
        class="MenuRow InboxRow"
        class:Selected={inboxScope.rootId === $selected_id && $selected_type === "WorkspaceProject"}
      >
        <button
          type="button"
          class="ItemButton"
          aria-label={$inbox_count > 0 ? `Inbox ${$inbox_count} 件` : "Inbox"}
          onclick={() => selectWorkspaceProject(inboxScope)}
        >
          <svg class="RowIcon" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M3 12L5.5 5.5C5.7 4.9 6.3 4.5 7 4.5H17C17.7 4.5 18.3 4.9 18.5 5.5L21 12V18C21 18.6 20.6 19 20 19H4C3.4 19 3 18.6 3 18V12Z"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linejoin="round"
            />
            <path
              d="M3 12H8L9.5 14H14.5L16 12H21"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          <span class="ItemText TextOverFlow">{inboxScope.name}</span>
          {#if $inbox_count > 0}
            <span class="SubsectionCount InboxCount">{$inbox_count}</span>
          {/if}
        </button>
      </div>
    {/if}
    {#if knowledgeScope}
      <!-- ナレッジの置き場所。Inbox と同じく、プロジェクトと並べずに専用の行に出す。 -->
      <div
        class="MenuRow KnowledgeRow"
        class:Selected={knowledgeScope.rootId === $selected_id &&
          $selected_type === "WorkspaceProject"}
      >
        <button
          type="button"
          class="ItemButton"
          aria-label={knowledgeScope.name}
          onclick={() => selectWorkspaceProject(knowledgeScope)}
        >
          <svg class="RowIcon" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M5 4h9a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4Z"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linejoin="round"
            />
            <path d="M8 18h9M19 7v14H9" fill="none" stroke="currentColor" stroke-width="2" />
          </svg>
          <span class="ItemText TextOverFlow">{knowledgeScope.name}</span>
        </button>
      </div>
    {/if}
    {#if $saved_searches.length > 0}
      <!-- 保存した検索（「探す」で保存した語）。押すと、その語で探す。 -->
      <div class="SavedSearches" role="group" aria-label="保存した検索">
        <div class="SavedSearchesHeading">保存した検索</div>
        {#each $saved_searches as item (item.query)}
          <div class="MenuRow SavedSearchRow">
            <button
              type="button"
              class="ItemButton"
              title={`「${item.query}」で探す`}
              onclick={() => openSearchView(item.query)}
            >
              <svg class="RowIcon" viewBox="0 0 24 24" aria-hidden="true">
                <circle
                  cx="11"
                  cy="11"
                  r="6.5"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                />
                <path
                  d="M16 16L20 20"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                />
              </svg>
              <span class="ItemText TextOverFlow">{item.name}</span>
            </button>
            <button
              type="button"
              class="SavedSearchRemove"
              aria-label={`保存した検索「${item.name}」を消す`}
              title="保存した検索を消す"
              onclick={() => removeSavedSearch(item.query)}>×</button
            >
          </div>
        {/each}
      </div>
    {/if}
    {#if workspace_open_error}
      <div class="WorkspaceOpenError" role="alert">{workspace_open_error}</div>
    {/if}
    <!-- ワークスペースを開いていないときは、プロジェクトの欄は出さない（入れる先が無い）。 -->
    {#if $workspace_store.activeWorkspacePath}
      <div class="ProjectSubsection" class:Expanded={workspaceProjectsExpanded}>
        <div class="Section ProjectSectionHeader">
          <button
            class="SectionToggle"
            type="button"
            aria-expanded={workspaceProjectsExpanded}
            aria-controls="workspace-project-list"
            aria-label={workspaceProjectsExpanded
              ? "プロジェクトを折りたたむ"
              : "プロジェクトを展開"}
            use:tooltip={{
              color: "var(--on-theme-tooltip-fg)",
              backgroundColor: "var(--on-theme-tooltip-bg)",
              content:
                "ワークスペースのフォルダーに保存されるプロジェクトです。本文や添付も同じフォルダーにまとめて保存されます。",
              force: true,
            }}
            onclick={() => (workspaceProjectsExpanded = !workspaceProjectsExpanded)}
          >
            <svg
              class="Logo"
              viewBox="0 0 24 24"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
              ><path
                d="M8 6H5c-.553 0-1-.448-1-1s.447-1 1-1h3c.553 0 1 .448 1 1s-.447 1-1 1zM13 10H5c-.553 0-1-.448-1-1s.447-1 1-1h8c.553 0 1 .448 1 1s-.447 1-1 1zM13 14H5c-.553 0-1-.448-1-1s.447-1 1-1h8c.553 0 1 .448 1 1s-.447 1-1 1z"
              ></path><path
                d="M18 2v8c0 .55-.45 1-1 1s-1-.45-1-1V2.5c0-.28-.22-.5-.5-.5h-13c-.28 0-.5.22-.5.5v19c0 .28.22.5.5.5h13c.28 0 .5-.22.5-.5V21c0-.55.45-1 1-1s1 .45 1 1v1c0 1.1-.9 2-2 2H2c-1.1 0-2-.9-2-2V2C0 .9.9 0 2 0h14c1.1 0 2 .9 2 2z"
              ></path><path
                d="M23.87 11.882c.31.54.045 1.273-.595 1.643l-9.65 5.57c-.084.05-.176.086-.265.11l-2.656.66c-.37.092-.72-.035-.88-.314-.162-.278-.09-.65.17-.913l1.907-1.958c.063-.072.137-.123.214-.167.004-.01.012-.015.012-.015l9.65-5.57c.64-.37 1.408-.234 1.72.305l.374.65z"
              ></path></svg
            >
            <span class="TextOverFlow">プロジェクト</span>
            <span class="SubsectionCount">{workspaceProjects.length}</span>
            <svg
              class="Chevron"
              class:Collapsed={!workspaceProjectsExpanded}
              viewBox="0 0 24 24"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <path
                d="M6 9L12 15L18 9"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          {#if $workspace_store.activeWorkspacePath}
            <IconButton
              tooltipContent="プロジェクトを追加"
              ariaLabel="プロジェクトを追加"
              variant="text"
              normalColor="var(--fg-muted)"
              activeColor="var(--fg-default)"
              onclick={addWorkspaceProject}
            >
              <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"
                ><path
                  d="M12 5V19M5 12H19"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                ></path></svg
              >
            </IconButton>
          {/if}
        </div>
        {#if project_add_error}
          <div class="ProjectAddError" role="alert">{project_add_error}</div>
        {/if}
        {#if workspaceProjectsExpanded}
          <div id="workspace-project-list" class="Contents ProjectContents">
            {#if workspaceProjects.length > 0}
              {#each workspaceProjects as proj (proj.rootId)}
                <div
                  class="MenuRow"
                  class:Selected={proj.rootId === $selected_id &&
                    $selected_type === "WorkspaceProject"}
                  data-id={proj.rootId}
                  data-section="WorkspaceProject"
                  use:projectDragAndDrop
                >
                  {#if renamingProjectId === proj.rootId}
                    <input
                      class="ProjectRenameInput"
                      type="text"
                      aria-label="プロジェクト名"
                      bind:value={renameDraft}
                      onkeydown={(event) => {
                        if (event.isComposing || event.keyCode === 229) return;
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void finishProjectRename(true);
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          event.stopPropagation();
                          void finishProjectRename(false);
                        }
                      }}
                      onblur={() => void finishProjectRename(true)}
                    />
                  {:else}
                    <button
                      type="button"
                      class="ProjectSelectButton"
                      use:ripple
                      aria-label={proj.name}
                      onclick={() => selectWorkspaceProject(proj)}
                    >
                      <span
                        class="ItemText TextOverFlow"
                        use:tooltip={{
                          color: "var(--on-theme-tooltip-fg)",
                          backgroundColor: "var(--on-theme-tooltip-bg)",
                          content: proj.name,
                        }}>{proj.name}</span
                      >
                    </button>
                  {/if}
                  <button
                    class="ui-action ProjectMenuTrigger"
                    aria-label={proj.name + "の操作"}
                    data-task-menu-trigger
                    onclick={(event) => openProjectMenu(event, proj, "WorkspaceProject")}>…</button
                  >
                </div>
              {/each}
            {:else}
              <div class="MenuRow EmptyProjectRow">
                <span class="ItemText TextOverFlow">プロジェクトなし</span>
              </div>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
  </div>
  <!-- いちばん下に「ヘルプ」（使い方・ショートカットキー）。ワークスペースを開く前も出す。 -->
  <div class="Footer">
    <div class="MenuRow HelpRow">
      <button type="button" class="ItemButton" onclick={() => openHelp()} title="ヘルプ (F1)">
        <svg class="RowIcon" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" />
          <path
            d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.7M12 17h.01"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <span class="ItemText TextOverFlow">ヘルプ</span>
      </button>
    </div>
  </div>
</div>
<Dialog
  show={show_workspace_delete}
  toggle={toggle_workspace_delete}
  header="ワークスペースプロジェクトの削除"
  content={`「${workspace_delete_target?.name ?? ""}」のノードと接続を削除します。子ノードは残り、必要ならワークスペースのルートに接続されます。元に戻す操作で復元できます。`}
  ok="削除する"
  danger={true}
  callback={callback_workspace_delete}
/>

<TaskMenu
  show={Boolean(projectMenu)}
  position={projectMenuPosition}
  menuItems={projectMenuItems}
  onclose={closeProjectMenu}
  onaction={(item) => {
    if (item.action === "rename") startProjectRename(projectMenu.project);
    else if (item.action === "up") moveProjectFromMenu(-1);
    else if (item.action === "down") moveProjectFromMenu(1);
    else if (item.action === "remove") deleteProjectFromMenu();
  }}
/>

<style>
  .Footer {
    margin-top: auto;
    padding: var(--sp2) var(--sp2);
    border-top: 1px solid var(--border-muted);
  }
  .Container {
    /* 見出しのアイコンの左端と、見出し・項目の文字の始まり。 */
    --menu-pad-x: var(--sp2);
    --menu-icon: 0.9375rem;
    --menu-text-x: calc(var(--menu-pad-x) + var(--menu-icon) + var(--sp2));
    /* 行は端から少し内側に置き、角を丸める（選択・ホバーの面が端に貼り付かないように）。 */
    --menu-row-h: 1.75rem;
    padding: var(--sp3) var(--sp2) var(--sp2);
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    overflow: hidden auto;
  }
  .Section {
    display: flex;
    flex-direction: row;
    box-sizing: border-box;
    position: relative;
    height: var(--menu-row-h);
    margin-top: var(--sp2);
    padding: 0 var(--menu-pad-x);
    width: 100%;
    color: var(--fg-default);
    align-items: center;
    font-weight: 600;
    font-size: var(--font-title-sm);
    letter-spacing: 0.04em;
  }
  .Contents {
    display: flex;
    flex-direction: column;
    width: 100%;
    max-height: 13.5rem;
    overflow: hidden auto;
  }
  .ProjectSubsection {
    display: flex;
    flex-direction: column;
    flex: 0 0 auto;
    min-height: 0;
    margin: 0 0 var(--sp2);
  }
  .ProjectSubsection.Expanded {
    flex: 0 1 auto;
  }
  .Chevron {
    width: 0.75rem;
    height: 0.75rem;
    flex-shrink: 0;
    transition: transform 0.12s ease;
  }
  .Chevron.Collapsed {
    transform: rotate(-90deg);
  }
  .SubsectionCount {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    min-width: 1.0125rem;
    height: 0.825rem;
    margin-left: var(--sp1);
    padding: 0 var(--sp1);
    border-radius: var(--shape-pill);
    color: var(--fg-muted);
    background-color: var(--hover-bg);
    font-size: var(--font-label-sm);
    font-weight: 700;
  }
  .ProjectContents {
    max-height: none;
    overflow-y: visible;
  }
  .Logo {
    width: var(--menu-icon);
    height: var(--menu-icon);
    flex-shrink: 0;
    fill: currentcolor;
    margin-right: var(--sp2);
  }
  /* 「プロジェクト」の見出しは、押すと畳める。見た目は「ワークスペース」の見出しと同じ。 */
  .ProjectSectionHeader {
    gap: var(--sp1);
    margin-top: var(--sp5);
    margin-bottom: var(--sp1);
    padding-right: 0;
  }
  .SectionToggle {
    display: flex;
    align-items: center;
    flex: 1 1 auto;
    min-width: 0;
    align-self: stretch;
    margin-left: calc(-1 * var(--menu-pad-x));
    padding-left: var(--menu-pad-x);
    border-radius: var(--shape-sm);
    color: inherit;
    font: inherit;
    letter-spacing: inherit;
    text-align: left;
    cursor: pointer;
  }
  .SectionToggle:hover {
    background-color: var(--hover-bg);
  }
  .SectionToggle:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .SectionToggle .Chevron {
    margin-left: var(--sp1);
    color: var(--fg-muted);
  }
  .ProjectMenuTrigger {
    margin-left: auto;
    flex: 0 0 auto;
    /* 実測 13x15。サイドバーで各プロジェクトの操作を開く唯一の入口なので、
       ここが最も小さいのは致命的だった。 */
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: var(--tap-min);
    min-height: var(--tap-min);
    /* ホバー・選択中・キーボードで入ったときだけ出す（全行に出すと賑やか）。場所は取ったまま。 */
    opacity: 0;
    color: var(--fg-muted);
  }
  .MenuRow:hover .ProjectMenuTrigger,
  .MenuRow.Selected .ProjectMenuTrigger,
  .MenuRow:focus-within .ProjectMenuTrigger {
    opacity: 1;
  }
  .MenuRow {
    display: flex;
    flex-direction: row;
    box-sizing: border-box;
    position: relative;
    flex: 0 0 var(--menu-row-h);
    height: var(--menu-row-h);
    min-height: var(--menu-row-h);
    margin-top: 1px;
    padding: 0 var(--sp1) 0 var(--menu-text-x);
    width: 100%;
    color: var(--fg-default);
    align-items: center;
    cursor: pointer;
    border-radius: var(--shape-sm);
    font-size: var(--font-body-sm);
    overflow: hidden;
  }
  span {
    display: block;
  }
  .MenuRow:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
    z-index: 1;
  }
  /* 項目の文字。和文と欧文（Inbox など）で行の高さが変わらないよう固定する。 */
  .ItemText {
    font-size: var(--font-body-sm);
    font-weight: 400;
    line-height: 1.125rem;
  }
  /* いちばん上の段: ワークスペース（名前を押すと全体を出す。右に開く・管理のボタン）。 */
  .WorkspaceCaption {
    display: flex;
    align-items: center;
    gap: var(--sp1);
    padding: 0 0 0 var(--sp2);
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
    font-weight: 600;
  }
  .WorkspaceCaption > span {
    flex: 1 1 auto;
    min-width: 0;
  }
  /* 見出しと名前の欄（選ぶ一覧のボタン・フォルダーを開く）のあいだを少しあける。 */
  .WorkspaceCaption + .WorkspaceHeader {
    margin-top: var(--sp2);
  }
  .WorkspaceHeader {
    gap: var(--sp1);
    height: auto;
    padding: 0;
  }
  /* 名前を押すと、登録済みのワークスペースから選ぶ一覧を開く。 */
  .WorkspaceHeader .WorkspacePicker {
    display: flex;
    align-items: center;
    gap: var(--sp2);
    min-height: 2rem;
    padding: 0 var(--sp2);
    border: 1px solid var(--border-muted);
    border-radius: var(--shape-sm);
    background-color: var(--canvas-subtle);
    transition:
      background-color 0.12s ease,
      border-color 0.12s ease;
  }
  .WorkspaceHeader .WorkspacePicker:hover,
  .WorkspaceHeader .WorkspacePicker[aria-expanded="true"] {
    border-color: var(--fg-muted);
    background-color: var(--hover-bg);
  }
  .PickerIcon {
    margin-right: 0;
    fill: none;
  }
  .PickerChevron {
    width: 0.75rem;
    height: 0.75rem;
    flex-shrink: 0;
    color: var(--fg-muted);
  }
  .WorkspaceMenu {
    position: absolute;
    top: calc(100% + var(--sp1));
    left: 0;
    right: 0;
    z-index: 100;
    display: flex;
    flex-direction: column;
    padding: var(--sp1) 0;
    background: var(--theme-color-Main-main);
    border: 1px solid var(--hover-bg);
    border-radius: var(--shape-sm);
    box-shadow: 0 0.15rem 0.375rem rgb(0 0 0 / 25%);
  }
  .WorkspaceMenuItem {
    display: flex;
    align-items: center;
    gap: var(--sp2);
    min-height: var(--menu-row-h);
    margin: 0 var(--sp1);
    /* 文字の始まりを、名前の欄の文字の位置にそろえる。 */
    padding: 0 var(--sp2) 0 var(--sp1);
    border-radius: var(--shape-xs);
    color: var(--fg-default);
    font-size: var(--font-body-sm);
    text-align: left;
    cursor: pointer;
  }
  .WorkspaceMenuItem:hover,
  .WorkspaceMenuItem:focus-visible {
    background-color: var(--hover-bg);
    outline: none;
  }
  .WorkspaceMenuSep {
    height: 1px;
    margin: var(--sp1) var(--sp2);
    background-color: var(--border-muted);
  }
  .MenuItemIcon {
    width: var(--menu-icon);
    height: var(--menu-icon);
    color: var(--fg-muted);
  }
  .MenuCheck {
    flex: 0 0 var(--menu-icon);
    text-align: center;
    color: var(--accent-fg);
  }
  .WorkspaceHeader .ItemButton {
    flex: 1 1 auto;
    min-width: 0;
    font: inherit;
    font-weight: 600;
  }
  .WorkspaceName {
    font-size: var(--font-title-sm);
  }
  /* 2 段目（ワークスペースの中）: アイコンと文字を、上の名前の欄のアイコン・文字と同じ列にそろえる
     （欄の内側の余白 + 枠の 1px）。 */
  .WorkspaceChildren {
    --menu-pad-x: calc(var(--sp2) + 1px);
    --menu-text-x: calc(var(--menu-pad-x) + var(--menu-icon) + var(--sp2));
    display: flex;
    flex-direction: column;
  }
  .WorkspaceChildren .Section {
    font-size: var(--font-body-sm);
    letter-spacing: 0;
  }
  /* まとまりごとに間をあける（近いものは同じ仲間に見える）: ワークスペース（見出しと名前）、
     Inbox と保存した検索、プロジェクト。Inbox はワークスペースの名前と別の行き先なので、
     名前にくっつけない。 */
  .InboxRow {
    margin-top: var(--sp4);
  }

  /* 項目の文字の位置はそろえたまま、アイコンを見出しのアイコンの列に置く。 */
  .RowIcon {
    position: absolute;
    left: var(--menu-pad-x);
    width: var(--menu-icon);
    height: var(--menu-icon);
    color: var(--accent-fg);
  }
  .SavedSearches {
    display: flex;
    flex-direction: column;
    margin-top: var(--sp1);
  }
  .SavedSearchesHeading {
    padding: var(--sp2) var(--sp1) var(--sp1) var(--menu-text-x);
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
  }
  .SavedSearchRemove {
    flex: 0 0 auto;
    min-width: var(--tap-min);
    min-height: var(--tap-min);
    border: 0;
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    cursor: pointer;
    opacity: 0;
  }
  .SavedSearchRow:hover .SavedSearchRemove,
  .SavedSearchRemove:focus-visible {
    opacity: 1;
  }
  .SavedSearchRemove:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .InboxCount {
    margin-left: auto;
    margin-right: var(--sp1);
  }
  .ItemButton,
  .ProjectSelectButton {
    display: flex;
    flex: 1 1 auto;
    align-items: center;
    align-self: stretch;
    min-width: 0;
    min-height: var(--tap-min);
    color: inherit;
    cursor: pointer;
    text-align: left;
  }
  .ProjectRenameInput {
    flex: 1 1 auto;
    min-width: 0;
    min-height: var(--tap-min);
    padding: 0 var(--sp1);
    border: 1px solid var(--accent-fg);
    border-radius: var(--shape-xs);
    background: transparent;
    color: inherit;
    font: inherit;
  }
  .ItemButton:focus-visible,
  .ProjectSelectButton:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .ItemButton .TextOverFlow,
  .ProjectSelectButton .TextOverFlow {
    flex: 1 1 auto;
    min-width: 0;
  }

  .MenuRow:not(.Selected):hover {
    background-color: var(--hover-bg);
  }
  button {
    border: none;
    padding: 0;
    margin: 0;
    border-radius: 0;
    background-color: transparent;
  }
  .Selected {
    background-color: color-mix(in srgb, var(--accent-fg) 16%, transparent);
  }
  .Selected::before {
    content: "";
    position: absolute;
    top: var(--sp1);
    left: 0;
    width: 3px;
    height: calc(100% - 2 * var(--sp1));
    border-radius: var(--shape-pill);
    background-color: var(--accent-fg);
    z-index: 99999;
  }
  .TextOverFlow {
    text-overflow: ellipsis;
    overflow: hidden;
    white-space: nowrap;
  }
  /* Drag and drop styles */
  :global(.NameTag) {
    position: absolute;
    top: -750rem;
    display: inline;
    background-color: var(--accent-fg);
    border: 1px solid var(--accent-fg);
    color: var(--fg-default);
    padding: 0 var(--sp2);
    z-index: 10000;
  }

  .MenuRow:global(.Dragging) {
    opacity: 0.6;
  }

  .MenuRow:global(.DragOverTop)::before {
    border-top: 0.15rem solid var(--accent-fg);
    position: absolute;
    content: "";
    height: var(--menu-row-h);
    padding: 0;
    width: 100%;
    box-sizing: border-box;
    z-index: 999999;
    pointer-events: none;
  }

  .MenuRow:global(.DragOverBottom)::before {
    border-bottom: 0.15rem solid var(--accent-fg);
    position: absolute;
    content: "";
    height: var(--menu-row-h);
    padding: 0;
    width: 100%;
    box-sizing: border-box;
    z-index: 999999;
    pointer-events: none;
  }

  .NoWorkspaceHint {
    flex: 1 1 auto;
    min-width: 0;
    font-size: var(--font-body-sm);
    color: var(--fg-default);
  }
  .WorkspaceIconBtn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    /* 1.3125rem は html が 75% なので実寸 21px。SC 2.5.8 の 24px を割る。 */
    width: var(--tap-min);
    height: var(--tap-min);
    padding: 0;
    border: 1px solid var(--hover-bg);
    border-radius: var(--shape-xs);
    background-color: var(--hover-bg);
    color: var(--fg-default);
    cursor: pointer;
    transition:
      background-color 0.12s ease,
      border-color 0.12s ease;
  }
  /* 名前の欄の横の「フォルダーを開く」は、欄と同じ高さ・角にそろえる。 */
  .WorkspaceHeader .WorkspaceIconBtn {
    width: 2rem;
    height: 2rem;
    border-radius: var(--shape-sm);
  }
  .WorkspaceIconBtn:hover {
    border-color: var(--fg-muted);
  }
  .WorkspaceIconBtn svg {
    width: 0.675rem;
    height: 0.675rem;
    flex-shrink: 0;
  }
  .WorkspaceOpenError {
    padding: 0 var(--sp2) var(--sp2) var(--menu-text-x);
    color: var(--theme-color-Error-light, #ffb4ab);
    font-size: var(--font-label-md);
  }
  .ProjectAddError {
    padding: 0 var(--sp2) var(--sp2) var(--menu-text-x);
    color: var(--theme-color-Error-light, #ffb4ab);
    font-size: var(--font-label-md);
  }
</style>
