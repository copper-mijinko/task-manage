<script>
  import { getContext, onDestroy, tick } from "svelte";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  import {
    buildOverview,
    expandLevel,
    isAncestor,
    visibleCount,
    OVERVIEW_CHILD_LIMIT,
    OVERVIEW_ROOT_LIMIT,
  } from "@features/overview/utils/overview";
  import { isoDate } from "@lib/utils/datetime_shortcuts";
  import { statusLabel } from "@lib/utils/status_labels";
  import { showNotice } from "@stores/notice";
  import { tooltip } from "@lib/actions";
  import { map_filter_mode } from "@features/overview/stores/map_filter_mode";
  import { table_selected_id } from "@stores";

  /**
   * 俯瞰マップ（マインドマップ）。中心のノードを真ん中に置き、1 段目の枝を左右に振り分けて
   * 広げる。枝は曲線でつなぎ、1 段目ごとの色を子孫が受け継ぐ。
   *
   * 一覧（ツリー）と違うところ:
   * - ノードは 1 回だけ置く。多親の 2 か所目と循環は小さな印にして、実際に置いた場所へ
   *   点線を引く（網の目の形が見える）。印を押すとその場所へ移る
   * - 大きいワークスペースでも読めるように、枝ごとに出す子の数と開ける深さを絞る。深い所は
   *   そのノードを中心にして描き直す（ダブルクリック・「中心に」。横に伸び続けない）。たどった道とほかの親から戻れる
   */
  const application = getContext(TREEGRID_APPLICATION);
  const records = application.records;
  const scope = application.scope;

  let expanded = $state(new Set());
  /** ノードごとの、出す子の数（「ほか N 件」で増やす）。 */
  let limits = $state(new Map());
  /** たどった道（最後が中心）。範囲を変えたら範囲の根だけに戻す。 */
  let trail = $state([]);
  let lastScope = $state(undefined);
  let scopeRoot = $derived(
    $scope || Object.values($records ?? {}).find((record) => !record.parents?.length)?.id
  );
  $effect(() => {
    if ($scope !== lastScope) {
      lastScope = $scope;
      expanded = new Set();
      limits = new Map();
      trail = [];
    }
  });
  /** 状態で絞る（内訳の区分）。空なら絞らない。 */
  let statuses = $state(new Set());
  function toggleStatus(key) {
    const next = new Set(statuses);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    statuses = next;
  }
  let filtering = $derived(statuses.size > 0 && statuses.size < 4);
  map_filter_mode.load();
  const FILTER_MODES = [
    { value: "hide", label: "隠す", title: "一致が無い枝は出さない（数が減る）" },
    {
      value: "dim",
      label: "薄くする",
      title: "何も消さずに、一致しないものを薄くする（全体の形を保つ）",
    },
  ];
  let today = isoDate(new Date());
  // 消えたノードは道から外す。
  let path = $derived(
    [scopeRoot, ...trail].filter((id, index) => id && (index === 0 || $records?.[id]))
  );
  let rootId = $derived(path[path.length - 1]);
  let tree = $derived(
    rootId
      ? buildOverview($records ?? {}, rootId, expanded, today, {
          limits,
          statuses,
          prune: $map_filter_mode !== "dim",
        })
      : null
  );
  const tip = (content) => ({
    content,
    color: "var(--on-theme-tooltip-fg)",
    backgroundColor: "var(--on-theme-tooltip-bg)",
    force: true,
  });
  let showHelp = $state(false);
  /** マップに出ている、選んだノード（中心以外）。 */
  let selectedInMap = $derived.by(() => {
    const id = $table_selected_id;
    if (!id || id === rootId || !tree) return null;
    const find = (node) => node.id === id || node.children.some(find);
    return find(tree) ? id : null;
  });
  /** 中心の、たどってきた所以外の親。 */
  let otherParents = $derived.by(() => {
    if (path.length < 2) return [];
    const previous = path[path.length - 2];
    return ($records?.[rootId]?.parents ?? [])
      .filter((parent) => !parent.archived && parent.id !== previous && $records?.[parent.id])
      .map((parent) => $records[parent.id]);
  });

  /** 枝の色（1 段目ごと。子孫は受け継ぐ）。ダーク・ライトのどちらでも線として見える色。 */
  const PALETTE = [
    "#4f9cf9",
    "#f59e0b",
    "#22c55e",
    "#a855f7",
    "#ef4444",
    "#14b8a6",
    "#ec4899",
    "#84cc16",
  ];

  /**
   * 1 段目を左右に振り分ける。並びはそのままに、見えている数が釣り合うように前から順に
   * 右・左へ置く（同じなら右）。
   */
  let sides = $derived.by(() => {
    const right = [];
    const left = [];
    let rightWeight = 0;
    let leftWeight = 0;
    (tree?.children ?? []).forEach((child, index) => {
      const item = { node: child, color: PALETTE[index % PALETTE.length] };
      const weight = visibleCount(child);
      if (rightWeight <= leftWeight) {
        right.push(item);
        rightWeight += weight;
      } else {
        left.push(item);
        leftWeight += weight;
      }
    });
    return { right, left };
  });

  function toggle(id) {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    expanded = next;
  }
  /** 開いている枝をすべて閉じる / 見えている枝を 1 段ずつ開く（多すぎるときは途中まで）。 */
  function collapseAll() {
    expanded = new Set();
    limits = new Map();
  }
  function expandVisible() {
    if (!tree) return;
    const result = expandLevel(tree, expanded);
    expanded = result.expanded;
    if (result.stopped)
      showNotice(
        "多いので、ここまで開きました。深い所は、ダブルクリックでそのノードを中心にして見てください"
      );
    else if (!result.added)
      showNotice(
        "ここで開けるのはここまでです。先は、ダブルクリックでそのノードを中心にして見てください"
      );
  }
  function showMore(node) {
    const base = node.depth === 0 ? OVERVIEW_ROOT_LIMIT : OVERVIEW_CHILD_LIMIT;
    limits = new Map(limits).set(node.id, (limits.get(node.id) ?? base) + base);
  }
  /** そのノードを中心にする。道にあればそこまで戻る。 */
  function focus(id) {
    const at = path.indexOf(id);
    trail = at >= 0 ? path.slice(1, at + 1) : [...path.slice(1), id];
  }

  async function open(id) {
    const outcome = await application.navigateToNode(id, { clearFilters: true });
    if (outcome?.error) showNotice(outcome.error);
  }
  /** 印から、実際に置いた場所へ移る（見える位置へ寄せて、少し光らせる）。 */
  function reveal(targetKey) {
    const element = stage?.querySelector(`[data-key="${targetKey}"]`);
    if (!element) return;
    element.scrollIntoView?.({ block: "center", inline: "center", behavior: "smooth" });
    element.querySelector(".NodeName")?.focus({ preventScroll: true });
    element.classList.remove("Flash");
    void element.offsetWidth;
    element.classList.add("Flash");
  }

  const total = (b) => b.done + b.doing + b.waiting + b.rest;
  const SEGMENTS = [
    { key: "done", label: "完了" },
    { key: "doing", label: "進行中" },
    { key: "waiting", label: "保留" },
    { key: "rest", label: "未着手・なし" },
  ];
  const breakdownText = (b) =>
    SEGMENTS.filter((segment) => b[segment.key])
      .map((segment) => `${segment.label} ${b[segment.key]}`)
      .join("・");
  const nameOf = (id) => $records?.[id]?.name || "（名前なし）";

  // ── 線（並べたあとの位置から描く） ──────────────────────────────────
  let stage = $state();
  let links = $state([]);
  let size = $state({ width: 0, height: 0 });
  function measure() {
    if (!stage) return;
    const base = stage.getBoundingClientRect();
    // 線の層は拡大縮小の内側にあるので、画面上の位置を拡大率で割って中の座標にする。
    const z = zoom;
    const boxes = new Map();
    const box = (element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: (rect.left - base.left) / z,
        right: (rect.right - base.left) / z,
        top: (rect.top - base.top) / z,
        bottom: (rect.bottom - base.top) / z,
      };
    };
    const elements = stage.querySelectorAll("[data-key]");
    for (const element of elements) boxes.set(element.dataset.key, box(element));
    const next = [];
    for (const element of elements) {
      const { key, parentKey, targetKey, side, color, kind } = element.dataset;
      const b = boxes.get(key);
      const a = parentKey ? boxes.get(parentKey) : null;
      if (a) {
        const leftSide = side === "left";
        const fromRoot = parentKey === "root";
        // 中心は真ん中から、ほかは線（下の縁）から出す。
        const sy = fromRoot ? (a.top + a.bottom) / 2 : a.bottom - 1;
        const sx = leftSide ? a.left : a.right;
        const ex = leftSide ? b.right : b.left;
        const ey = b.bottom - 1;
        const mid = (sx + ex) / 2;
        next.push({
          d: `M${sx},${sy} C${mid},${sy} ${mid},${ey} ${ex},${ey}`,
          color,
          width: fromRoot ? 3 : 1.75,
          key,
        });
      }
      // 印から、実際に置いた場所へ（点線）。
      const t = targetKey ? boxes.get(targetKey) : null;
      if (t) {
        const sy = (b.top + b.bottom) / 2;
        const ey = (t.top + t.bottom) / 2;
        const toLeft = (t.left + t.right) / 2 < (b.left + b.right) / 2;
        const sx = toLeft ? b.left : b.right;
        const ex = toLeft ? t.right : t.left;
        // 同じ列どうしは、外へふくらませる。
        const bulge = Math.max(48, Math.abs(ex - sx) / 2) * (toLeft ? -1 : 1);
        const sameColumn = Math.abs(ex - sx) < 48;
        const c1 = sameColumn ? sx + 64 * (side === "left" ? -1 : 1) : sx + bulge;
        const c2 = sameColumn ? ex + 64 * (side === "left" ? -1 : 1) : ex - bulge;
        // 同じ高さどうしは、上へ弧にして枝の線と重ならないように。
        const flat = Math.abs(ey - sy) < 16;
        const lift = Math.min(sy, ey) - 36;
        next.push({
          d: flat
            ? `M${sx},${sy} C${sx},${lift} ${ex},${lift} ${ex},${ey}`
            : `M${sx},${sy} C${c1},${sy} ${c2},${ey} ${ex},${ey}`,
          color,
          width: 1.5,
          key: `${key}->${targetKey}`,
          cross: kind,
        });
      }
    }
    links = next;
    // 線の層を除いた、並べた中身の大きさ（scrollWidth だと前の線の層の大きさが残る）。
    size = { width: base.width / z, height: base.height / z };
  }
  // 木が変わったら（開閉・名前・状態）、並べ終わってから描き直す。
  $effect(() => {
    void tree;
    void sides;
    void zoom;
    tick().then(measure);
  });

  // ── 視野の移動と拡大縮小 ────────────────────────────────────────────
  const MIN_ZOOM = 0.3;
  const MAX_ZOOM = 2;
  let zoom = $state(1);
  /** 拡大率を変える。`at`（画面上の点）の下の中身が動かないように、スクロールを合わせる。 */
  function zoomTo(next, at) {
    if (!canvas) return;
    const value = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(next * 100) / 100));
    if (value === zoom) return;
    const rect = canvas.getBoundingClientRect();
    const px = at ? at.x - rect.left : rect.width / 2;
    const py = at ? at.y - rect.top : rect.height / 2;
    const style = getComputedStyle(canvas);
    const padX = parseFloat(style.paddingLeft) || 0;
    const padY = parseFloat(style.paddingTop) || 0;
    const cx = (canvas.scrollLeft + px - padX) / zoom;
    const cy = (canvas.scrollTop + py - padY) / zoom;
    zoom = value;
    tick().then(() => {
      canvas.scrollLeft = cx * value + padX - px;
      canvas.scrollTop = cy * value + padY - py;
    });
  }
  /** 全体がペインに収まる拡大率にする（大きくはしない）。 */
  function fit() {
    if (!canvas || !stage) return;
    const style = getComputedStyle(canvas);
    const padX = (parseFloat(style.paddingLeft) || 0) * 2;
    const padY = (parseFloat(style.paddingTop) || 0) * 2;
    const rect = stage.getBoundingClientRect();
    const width = rect.width / zoom;
    const height = rect.height / zoom;
    const value = Math.min(
      1,
      (canvas.clientWidth - padX) / width,
      (canvas.clientHeight - padY) / height
    );
    zoom = Math.max(MIN_ZOOM, Math.floor(value * 100) / 100);
    tick().then(() => {
      canvas.scrollLeft = (canvas.scrollWidth - canvas.clientWidth) / 2;
      canvas.scrollTop = (canvas.scrollHeight - canvas.clientHeight) / 2;
    });
  }
  // Ctrl（Mac は ⌘）＋ホイール、トラックパッドのピンチで拡大縮小。止めるので passive にしない。
  $effect(() => {
    if (!canvas) return;
    const onWheel = (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      zoomTo(zoom * Math.exp(-event.deltaY * 0.002), { x: event.clientX, y: event.clientY });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  });
  // 何も無い所をつかんで動かす（ボタンの上では動かさない）。
  let drag = $state(null);
  function onPointerDown(event) {
    if (event.button !== 0 && event.button !== 1) return;
    if (event.button === 0 && event.target.closest?.("button, a, input, .Port")) return;
    drag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: canvas.scrollLeft,
      top: canvas.scrollTop,
    };
    canvas.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  }
  function onPointerMove(event) {
    if (connect && event.pointerId === connect.pointerId) {
      moveConnect(event);
      return;
    }
    if (!drag || event.pointerId !== drag.id) return;
    canvas.scrollLeft = drag.left - (event.clientX - drag.x);
    canvas.scrollTop = drag.top - (event.clientY - drag.y);
  }
  function onPointerUp(event) {
    if (connect && event.pointerId === connect.pointerId) {
      void endConnect(event);
      return;
    }
    if (!drag || event.pointerId !== drag.id) return;
    canvas.releasePointerCapture?.(event.pointerId);
    drag = null;
  }
  /** 何も無い所のダブルクリック: 全体を収める ⇄ 100%（指している所を中心に）。 */
  function onCanvasDoubleClick(event) {
    if (event.target.closest?.("button, a, input, .Port, [data-node-id]")) return;
    if (zoom === 1) fit();
    else zoomTo(1, { x: event.clientX, y: event.clientY });
  }
  /** マップの中にいるとき、＋ − 0 で拡大・縮小・100%。 */
  function onMapKey(event) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target.closest?.("input, textarea, [contenteditable]")) return;
    if (event.key === "+" || event.key === "=") zoomTo(zoom * 1.25);
    else if (event.key === "-") zoomTo(zoom / 1.25);
    else if (event.key === "0") zoomTo(1);
    else return;
    event.preventDefault();
  }

  // ── 線をつなぐ・付け替える・外す ──────────────────────────────────
  /**
   * - `link`: ノードの線の出口（外側の端）からドラッグして、落とした先をそのノードの子にする
   * - `move`: 線の入口（子の側の端）をドラッグして、落とした先へ親を付け替える。何も無い所に
   *   落とすと、その親から外す（確かめてから）
   * 輪になるときは確かめる。どれも「元に戻す」で戻せる。
   */
  let connect = $state(null);
  /** 落としたあとの確かめ（輪になる・外す）。 */
  let confirmation = $state(null);
  const point = (event) => {
    const base = stage.getBoundingClientRect();
    return { x: (event.clientX - base.left) / zoom, y: (event.clientY - base.top) / zoom };
  };
  function startConnect(event, mode, nodeId, parentKey) {
    if (event.button !== 0 || !stage) return;
    event.stopPropagation();
    event.preventDefault();
    const port = event.currentTarget.getBoundingClientRect();
    const base = stage.getBoundingClientRect();
    const from = {
      x: (port.left + port.width / 2 - base.left) / zoom,
      y: (port.top + port.height / 2 - base.top) / zoom,
    };
    const parentId = parentKey
      ? stage.querySelector(`[data-key="${parentKey}"]`)?.dataset.nodeId
      : null;
    confirmation = null;
    connect = {
      mode,
      nodeId,
      parentId,
      from,
      to: from,
      targetId: null,
      pointerId: event.pointerId,
    };
    canvas.setPointerCapture?.(event.pointerId);
  }
  function moveConnect(event) {
    const target = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest?.(".Stage [data-node-id]");
    const targetId = target?.dataset.nodeId ?? null;
    connect = {
      ...connect,
      to: point(event),
      targetId: targetId === connect.nodeId ? null : targetId,
    };
  }
  const connectPath = ({ from, to }) => {
    const mid = (from.x + to.x) / 2;
    return `M${from.x},${from.y} C${mid},${from.y} ${mid},${to.y} ${to.x},${to.y}`;
  };
  const parentIds = (id) =>
    ($records?.[id]?.parents ?? []).filter((parent) => !parent.archived).map((parent) => parent.id);
  async function endConnect(event) {
    const current = connect;
    connect = null;
    canvas.releasePointerCapture?.(event.pointerId);
    if (!current) return;
    const { mode, nodeId, parentId, targetId } = current;
    // 確かめの吹き出しは落とした所に出す（窓からはみ出さないように寄せる。下の端なら上に出す）。
    const at = {
      x: Math.min(Math.max(event.clientX, 190), window.innerWidth - 190),
      y: event.clientY,
      above: event.clientY > window.innerHeight - 160,
    };
    if (mode === "link") {
      // nodeId の子に targetId をつなぐ。
      if (!targetId || targetId === nodeId) return;
      if (parentIds(targetId).includes(nodeId)) {
        showNotice(`「${nameOf(targetId)}」は、もう「${nameOf(nodeId)}」の子です`);
        return;
      }
      const run = () =>
        application.connect(
          { childId: targetId, addParentId: nodeId },
          `「${nameOf(targetId)}」を「${nameOf(nodeId)}」の子にもしました`
        );
      if (isAncestor($records ?? {}, targetId, nodeId))
        confirmation = {
          at,
          message: `「${nameOf(targetId)}」は「${nameOf(nodeId)}」の祖先なので、輪（循環）になります`,
          label: "それでもつなぐ",
          run,
        };
      else await run();
      return;
    }
    // move: nodeId の親を parentId から targetId へ。
    if (!parentId) return;
    if (!targetId) {
      if (parentIds(nodeId).length < 2) {
        showNotice(
          `親が 1 つだけなので外せません（ほかの親へ付け替えるか、アーカイブしてください）`
        );
        return;
      }
      confirmation = {
        at,
        message: `「${nameOf(nodeId)}」を「${nameOf(parentId)}」から外します（ほかの親の下には残ります）`,
        label: "外す",
        run: () =>
          application.connect(
            { childId: nodeId, removeParentId: parentId },
            `「${nameOf(nodeId)}」を「${nameOf(parentId)}」から外しました`
          ),
      };
      return;
    }
    if (targetId === parentId) return;
    if (parentIds(nodeId).includes(targetId)) {
      showNotice(`「${nameOf(nodeId)}」は、もう「${nameOf(targetId)}」の子です`);
      return;
    }
    const run = () =>
      application.connect(
        { childId: nodeId, addParentId: targetId, removeParentId: parentId },
        `「${nameOf(nodeId)}」を「${nameOf(parentId)}」から「${nameOf(targetId)}」へ移しました`
      );
    if (isAncestor($records ?? {}, nodeId, targetId))
      confirmation = {
        at,
        message: `「${nameOf(targetId)}」は「${nameOf(nodeId)}」の子孫なので、輪（循環）になります`,
        label: "それでも移す",
        run,
      };
    else await run();
  }
  async function confirmConnect() {
    const current = confirmation;
    confirmation = null;
    await current?.run();
  }
  let confirmButton = $state();
  // 出したら、すぐキーボードで選べるように。
  $effect(() => {
    if (confirmation && confirmButton) confirmButton.focus();
  });
  $effect(() => {
    if (!confirmation) return;
    const onKey = (event) => {
      if (event.key === "Escape") confirmation = null;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // 中心が変わったら、中心が見える位置へ。
  let canvas = $state();
  let centeredFor;
  $effect(() => {
    const id = rootId;
    if (!canvas || !id || centeredFor === id) return;
    centeredFor = id;
    tick().then(() => {
      const root = canvas?.querySelector('[data-key="root"]');
      if (!root) return;
      const a = canvas.getBoundingClientRect();
      const b = root.getBoundingClientRect();
      canvas.scrollLeft += b.left + b.width / 2 - (a.left + a.width / 2);
      canvas.scrollTop += b.top + b.height / 2 - (a.top + a.height / 2);
    });
  });
  let observer;
  $effect(() => {
    if (!stage || typeof ResizeObserver !== "function") return;
    observer = new ResizeObserver(() => measure());
    observer.observe(stage);
    return () => observer?.disconnect();
  });
  onDestroy(() => observer?.disconnect());
</script>

{#snippet breakdownBar(node)}
  <span
    class="Breakdown"
    role="img"
    aria-label={`子孫 ${node.descendantCount} 件の状態：${breakdownText(node.breakdown)}`}
    title={`子孫 ${node.descendantCount} 件：${breakdownText(node.breakdown)}`}
  >
    {#each SEGMENTS as segment (segment.key)}
      {#if node.breakdown[segment.key]}
        <span
          class="Segment"
          data-segment={segment.key}
          style:flex-grow={node.breakdown[segment.key] / total(node.breakdown)}
        ></span>
      {/if}
    {/each}
  </span>
{/snippet}

{#snippet stub(node, color, parentKey, side)}
  <!-- 多親の 2 か所目・循環: 中身を出さず、実際に置いた場所へ点線を引く。 -->
  <div
    class="Node Stub"
    class:Unmatched={!node.matched}
    data-kind={node.cycle ? "cycle" : "repeat"}
    style:--branch={color}
    data-node-id={node.id}
    data-key={node.key}
    data-parent-key={parentKey}
    data-target-key={node.targetKey}
    data-side={side}
    data-color={color}
  >
    <span
      class="Port In"
      aria-hidden="true"
      title="線の端をドラッグして、ほかの親へ付け替える（何も無い所に落とすと外す）"
      onpointerdown={(event) => startConnect(event, "move", node.id, parentKey)}
    ></span>
    <button
      type="button"
      class="NodeName"
      title={node.cycle
        ? `${node.name}\n祖先に戻る循環です（点線の先）。押すとそこへ移ります`
        : `${node.name}\nほかの場所にも置いています（点線の先）。押すとそこへ移ります`}
      aria-label={`${node.name}（${node.cycle ? "循環。祖先" : "ほかの場所"}へ移る）`}
      onclick={() => reveal(node.targetKey)}
    >
      <span class="StubMark" aria-hidden="true">{node.cycle ? "↻" : "⤳"}</span>
      <span class="NameText">{node.name}</span>
    </button>
  </div>
{/snippet}

{#snippet label(node, color, parentKey, side)}
  <div
    class="Node"
    class:Top={node.depth === 1}
    class:Selected={$table_selected_id === node.id}
    class:Unmatched={!node.matched}
    class:NoMatch={!node.matched && node.matchCount === 0}
    class:DropTarget={connect?.targetId === node.id}
    style:--branch={color}
    data-status={node.status ?? ""}
    data-node-id={node.id}
    data-key={node.key}
    data-parent-key={parentKey}
    data-side={side}
    data-color={color}
  >
    <span
      class="Port In"
      aria-hidden="true"
      title="線の端をドラッグして、ほかの親へ付け替える（何も無い所に落とすと外す）"
      onpointerdown={(event) => startConnect(event, "move", node.id, parentKey)}
    ></span>
    <span
      class="Port Out"
      aria-hidden="true"
      title="ドラッグして、落とした先をこの子にする"
      onpointerdown={(event) => startConnect(event, "link", node.id, null)}
    ></span>
    <button
      type="button"
      class="NodeName"
      title={[
        node.name,
        node.status ? statusLabel(node.status) : "",
        "押すと開く・ダブルクリックで中心に",
      ]
        .filter(Boolean)
        .join("\n")}
      onclick={() => open(node.id)}
      ondblclick={() => focus(node.id)}
    >
      <span class="StatusDot" aria-hidden="true"></span>
      <span class="NameText">{node.name}</span>
    </button>
    {#if node.parentCount > 1}
      <span class="Badge" title={`親が ${node.parentCount} つあります`}>親 {node.parentCount}</span>
    {/if}
    {#if application.isInbox?.(node.id) && node.childCount}
      <span class="Badge Warn" title={`未仕分け ${node.childCount} 件`}
        >未仕分け {node.childCount}</span
      >
    {/if}
    {#if node.staleDays}
      <span class="Badge Warn" title={`止まっています（${node.staleDays} 日更新なし）`}
        >{node.staleDays}日</span
      >
    {/if}
    {#if node.matchCount && !node.expanded}
      <span class="Badge Match" title={`子孫に、絞り込みに一致するものが ${node.matchCount} 件`}
        >一致 {node.matchCount}</span
      >
    {/if}
    {#if node.descendantCount > 0 && !node.expanded}
      {@render breakdownBar(node)}
    {/if}
    {#if node.childCount && node.deep}
      <button
        type="button"
        class="Toggle Focus"
        aria-label={`${node.name}を中心にする（子 ${node.childCount} 件）`}
        title="このノードを中心にして、その先を描き直す"
        onclick={() => focus(node.id)}>中心に +{node.childCount}</button
      >
    {:else if node.childCount}
      <button
        type="button"
        class="Toggle"
        aria-expanded={node.expanded ? "true" : "false"}
        aria-label={`${node.name}の子 ${node.childCount} 件を${node.expanded ? "畳む" : "開く"}`}
        onclick={() => toggle(node.id)}>{node.expanded ? "−" : `+${node.childCount}`}</button
      >
    {/if}
  </div>
{/snippet}

{#snippet more(node, color, side)}
  {#if node.hiddenCount}
    <li class="Branch" class:LeftBranch={side === "left"} role="none">
      <div
        class="Node More"
        style:--branch={color}
        data-key={`${node.key}/more`}
        data-parent-key={node.key}
        data-side={side}
        data-color={color}
      >
        <button
          type="button"
          class="NodeName"
          aria-label={`${node.name}の残りの子 ${node.hiddenCount} 件のうち、続きを出す`}
          onclick={() => showMore(node)}>ほか {node.hiddenCount} 件</button
        >
        {#if node.depth > 0}
          <button
            type="button"
            class="Toggle Focus"
            aria-label={`${node.name}を中心にする`}
            onclick={() => focus(node.id)}>中心に</button
          >
        {/if}
      </div>
    </li>
  {/if}
{/snippet}

{#snippet branch(node, color, parentKey, side)}
  {#if node.repeat || node.cycle}
    <li class="Branch" class:LeftBranch={side === "left"} role="treeitem" aria-selected="false">
      {@render stub(node, color, parentKey, side)}
    </li>
  {:else}
    <li
      class="Branch"
      class:LeftBranch={side === "left"}
      role="treeitem"
      aria-selected={$table_selected_id === node.id}
      aria-expanded={node.childCount && !node.deep ? node.expanded : undefined}
    >
      {@render label(node, color, parentKey, side)}
      {#if node.expanded && node.children.length}
        <ul class="Kids" role="group">
          {#each node.children as child (child.key)}
            {@render branch(child, color, node.key, side)}
          {/each}
          {@render more(node, color, side)}
        </ul>
      {/if}
    </li>
  {/if}
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section class="OverviewMap" aria-label="マップ" onkeydown={onMapKey}>
  <div class="MapBar">
    <!-- 凡例がそのまま、状態で絞るボタン（何も押していなければ全部）。 -->
    <div class="Legend" role="group" aria-label="状態で絞る">
      {#each SEGMENTS as segment (segment.key)}
        <button
          type="button"
          class="LegendItem"
          aria-pressed={statuses.has(segment.key) ? "true" : "false"}
          use:tooltip={tip(`${segment.label}で絞る（もう一度押すと外す）`)}
          onclick={() => toggleStatus(segment.key)}
          ><span class="Swatch" data-segment={segment.key}></span>{segment.label}</button
        >
      {/each}
      {#if filtering}
        <span class="FilterMode" role="radiogroup" aria-label="一致しない枝">
          {#each FILTER_MODES as mode (mode.value)}
            <button
              type="button"
              role="radio"
              class="FilterModeOption"
              aria-checked={$map_filter_mode === mode.value ? "true" : "false"}
              use:tooltip={tip(mode.title)}
              onclick={() => map_filter_mode.set(mode.value)}>{mode.label}</button
            >
          {/each}
        </span>
        <button
          type="button"
          class="MapTool"
          aria-label="絞り込みを外す"
          use:tooltip={tip("絞り込みを外す")}
          onclick={() => (statuses = new Set())}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      {/if}
    </div>
    <div class="Tools">
      <!-- 選んだノードを中心に（ラベルの中に出すと、選んだときに左側のラベルがずれてダブルクリックが外れる）。 -->
      {#if selectedInMap}
        <button
          type="button"
          class="MapTool"
          aria-label={`${nameOf(selectedInMap)}を中心にする`}
          use:tooltip={tip(
            `「${nameOf(selectedInMap)}」を中心にする（ラベルのダブルクリックでも）`
          )}
          onclick={() => focus(selectedInMap)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"
            ><circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2" /><path
              d="M12 2v3M12 19v3M2 12h3M19 12h3"
            /></svg
          >
        </button>
      {/if}
      <button
        type="button"
        class="MapTool"
        aria-label="1 段開く"
        use:tooltip={tip("見えている枝を 1 段開く")}
        onclick={expandVisible}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 14l5 5 5-5M7 10l5-5 5 5" /></svg>
      </button>
      <button
        type="button"
        class="MapTool"
        aria-label="すべて畳む"
        use:tooltip={tip("すべて畳む")}
        onclick={collapseAll}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 20l5-5 5 5M7 4l5 5 5-5" /></svg>
      </button>
      <span class="ToolSep" aria-hidden="true"></span>
      <div class="ZoomControls" role="group" aria-label="拡大縮小">
        <button
          type="button"
          class="MapTool"
          aria-label="縮小"
          use:tooltip={tip("縮小（Ctrl＋ホイール・ピンチ・−）")}
          onclick={() => zoomTo(zoom / 1.25)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"
            ><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.5 15.5L20 20M7.5 10.5h6" /></svg
          >
        </button>
        <button
          type="button"
          class="MapTool ZoomValue"
          aria-label={`拡大率 ${Math.round(zoom * 100)}%（押すと 100% に戻す）`}
          use:tooltip={tip("100% に戻す（0）")}
          onclick={() => zoomTo(1)}>{Math.round(zoom * 100)}%</button
        >
        <button
          type="button"
          class="MapTool"
          aria-label="拡大"
          use:tooltip={tip("拡大（Ctrl＋ホイール・ピンチ・＋）")}
          onclick={() => zoomTo(zoom * 1.25)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"
            ><circle cx="10.5" cy="10.5" r="6.5" /><path
              d="M15.5 15.5L20 20M7.5 10.5h6M10.5 7.5v6"
            /></svg
          >
        </button>
        <button
          type="button"
          class="MapTool"
          aria-label="全体を収める"
          use:tooltip={tip("全体をペインに収める（何も無い所をダブルクリックでも）")}
          onclick={fit}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"
            ><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" /></svg
          >
        </button>
      </div>
      <span class="ToolSep" aria-hidden="true"></span>
      <button
        type="button"
        class="MapTool"
        aria-label="マップの操作"
        aria-expanded={showHelp ? "true" : "false"}
        aria-controls="overview-help"
        use:tooltip={tip("マップの操作")}
        onclick={() => (showHelp = !showHelp)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"
          ><circle cx="12" cy="12" r="9" /><path
            d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.7M12 17h.01"
          /></svg
        >
      </button>
    </div>
  </div>
  {#if showHelp}
    <div class="Help" id="overview-help">
      <ul>
        <li><b>押す</b>: 開く（詳細）／<b>ダブルクリック</b>: そのノードを中心に描き直す</li>
        <li>
          <b>何も無い所をドラッグ</b>（中ボタンはどこでも）: 視野を動かす／<b>ホイール</b>:
          上下（Shift で左右）
        </li>
        <li><b>Ctrl（⌘）＋ホイール・ピンチ</b>: 指している所を中心に拡大縮小</li>
        <li>
          <b>＋ − 0</b>: 拡大・縮小・100%／<b>何も無い所をダブルクリック</b>: 全体を収める ⇄ 100%
        </li>
        <li>
          <b>ラベルの端の丸をドラッグ</b>: 外側の端 → 落とした先を子に、内側の端 →
          親を付け替える（何も無い所に落とすと外す）
        </li>
        <li>枝の色は 1 段目ごと、帯は子孫の状態の内訳、点線はほかの場所・循環へのつながり</li>
      </ul>
    </div>
  {/if}
  {#if path.length > 1 || otherParents.length}
    <nav class="Trail" aria-label="マップの中心">
      {#each path as id, index (id + ":" + index)}
        {#if index > 0}<span class="TrailSep" aria-hidden="true">›</span>{/if}
        {#if index === path.length - 1}
          <strong class="TrailHere" aria-current="location">{nameOf(id)}</strong>
        {:else}
          <button type="button" class="TrailItem" onclick={() => focus(id)}>{nameOf(id)}</button>
        {/if}
      {/each}
      {#if otherParents.length}
        <span class="OtherParents">
          <span class="OtherLabel">ほかの親:</span>
          {#each otherParents as parent (parent.id)}
            <button
              type="button"
              class="TrailItem"
              aria-label={`ほかの親 ${parent.name || "（名前なし）"}を中心にする`}
              onclick={() => focus(parent.id)}>{parent.name || "（名前なし）"}</button
            >
          {/each}
        </span>
      {/if}
    </nav>
  {/if}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="MapCanvas"
    class:Dragging={drag}
    class:Connecting={connect}
    bind:this={canvas}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerUp}
    ondblclick={onCanvasDoubleClick}
  >
    {#if tree}
      <div class="Zoom" style:zoom>
        <div class="Stage" bind:this={stage} role="tree" aria-label="俯瞰マップ">
          <svg
            class="Links"
            width={size.width}
            height={size.height}
            viewBox={`0 0 ${size.width} ${size.height}`}
            aria-hidden="true"
          >
            {#if connect}
              <path class="Rubber" d={connectPath(connect)} />
            {/if}
            {#each links as link (link.key)}
              <path
                d={link.d}
                stroke={link.cross === "cycle" ? "var(--theme-color-Warning-main)" : link.color}
                stroke-width={link.width}
                class:Cross={link.cross}
              />
            {/each}
          </svg>
          <ul class="Side SideLeft" role="group" id="overview-left">
            {#each sides.left as item (item.node.key)}
              {@render branch(item.node, item.color, "root", "left")}
            {/each}
          </ul>
          <div
            class="RootItem"
            role="treeitem"
            aria-selected={$table_selected_id === tree.id}
            aria-expanded="true"
            aria-owns="overview-left overview-right"
          >
            <div
              class="Node RootNode"
              class:Selected={$table_selected_id === tree.id}
              class:DropTarget={connect?.targetId === tree.id}
              data-node-id={tree.id}
              data-key="root"
            >
              <!-- 線の出口（左右）。ここからドラッグして、落とした先を子にする。 -->
              <span
                class="Port Out RootPort PortLeft"
                aria-hidden="true"
                title="ドラッグして、落とした先をこの子にする"
                onpointerdown={(event) => startConnect(event, "link", tree.id, null)}
              ></span>
              <span
                class="Port Out RootPort PortRight"
                aria-hidden="true"
                title="ドラッグして、落とした先をこの子にする"
                onpointerdown={(event) => startConnect(event, "link", tree.id, null)}
              ></span>
              <button
                type="button"
                class="NodeName"
                title={tree.name}
                onclick={() => open(tree.id)}
              >
                <span class="NameText">{tree.name}</span>
              </button>
              {#if tree.descendantCount > 0}
                {@render breakdownBar(tree)}
              {/if}
              {#if filtering}
                <span class="Badge Match">一致 {tree.matchCount ?? 0} 件</span>
              {/if}
              {#if tree.hiddenCount}
                <button
                  type="button"
                  class="Toggle"
                  aria-label={`${tree.name}の残りの子 ${tree.hiddenCount} 件のうち、続きを出す`}
                  onclick={() => showMore(tree)}>ほか {tree.hiddenCount} 件</button
                >
              {/if}
            </div>
          </div>
          <ul class="Side SideRight" role="group" id="overview-right">
            {#each sides.right as item (item.node.key)}
              {@render branch(item.node, item.color, "root", "right")}
            {/each}
          </ul>
        </div>
      </div>
    {/if}
  </div>
  {#if confirmation}
    <div
      class="Confirm"
      role="alertdialog"
      aria-label="線の変更の確かめ"
      class:Above={confirmation.at.above}
      style:left={`${confirmation.at.x}px`}
      style:top={`${confirmation.at.y}px`}
    >
      <p>{confirmation.message}</p>
      <div class="ConfirmActions">
        <button type="button" class="BarButton" bind:this={confirmButton} onclick={confirmConnect}
          >{confirmation.label}</button
        >
        <button type="button" class="BarButton" onclick={() => (confirmation = null)}>やめる</button
        >
      </div>
    </div>
  {/if}
</section>

<style>
  .OverviewMap {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-height: 0;
  }
  .MapBar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp1) var(--sp2);
    padding: var(--sp1) var(--sp2);
    border-bottom: 1px solid var(--border-muted);
    font-size: var(--font-label-sm);
  }
  .Legend {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px;
    color: var(--fg-muted);
  }
  .LegendItem {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: calc(var(--tap-min) - 6px);
    padding: 0 var(--sp1);
    border: 1px solid transparent;
    border-radius: 999px;
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    white-space: nowrap;
    cursor: pointer;
  }
  .LegendItem:hover,
  .MapTool:hover {
    background-color: var(--hover-bg);
  }
  .LegendItem[aria-pressed="true"] {
    border-color: var(--border-default);
    background-color: var(--hover-bg);
    color: var(--fg-default);
    font-weight: 600;
  }
  .LegendItem:focus-visible,
  .MapTool:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .FilterMode {
    display: inline-flex;
    margin-left: var(--sp1);
    padding: 1px;
    border: 1px solid var(--border-default);
    border-radius: var(--shape-sm);
  }
  .FilterModeOption {
    min-height: calc(var(--tap-min) - 8px);
    padding: 0 var(--sp1);
    border: 0;
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    white-space: nowrap;
    cursor: pointer;
  }
  .FilterModeOption[aria-checked="true"] {
    background-color: var(--hover-bg);
    color: var(--fg-default);
    font-weight: 600;
  }
  .FilterModeOption:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  /* 右側の道具: アイコンのボタン（名前はツールチップと読み上げで示す）。 */
  .Tools,
  .ZoomControls {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    margin-left: auto;
  }
  .ZoomControls {
    margin-left: 0;
  }
  .MapTool {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    min-width: var(--tap-min);
    min-height: var(--tap-min);
    padding: 0;
    border: 0;
    border-radius: var(--shape-sm);
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    cursor: pointer;
  }
  .MapTool svg {
    width: 18px;
    height: 18px;
    fill: none;
    stroke: currentcolor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .MapTool:hover,
  .MapTool[aria-expanded="true"] {
    color: var(--fg-default);
  }
  .ZoomValue {
    min-width: 3.2em;
    font-size: var(--font-label-sm);
    font-variant-numeric: tabular-nums;
  }
  .ToolSep {
    width: 1px;
    height: 18px;
    margin: 0 2px;
    background-color: var(--border-muted);
  }
  .Help {
    padding: var(--sp1) var(--sp3);
    border-bottom: 1px solid var(--border-muted);
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
  }
  .Help ul {
    margin: 0;
    padding-left: 1.1em;
  }
  .Help b {
    color: var(--fg-default);
    font-weight: 600;
  }
  .Zoom {
    min-width: 100%;
    min-height: 100%;
    display: flex;
  }
  .MapCanvas.Dragging {
    cursor: grabbing;
    user-select: none;
  }
  /* 線の出口（外側の端）と入口（子の側の端）。ラベルに乗ったとき・つないでいるときに出す。 */
  .Port {
    position: absolute;
    z-index: 1;
    bottom: -6px;
    width: 11px;
    height: 11px;
    border: 2px solid var(--branch, var(--border-default));
    border-radius: 50%;
    background-color: var(--canvas-default, var(--bg-default, #1e1e1e));
    cursor: crosshair;
    opacity: 0;
    transition: opacity 0.12s;
    touch-action: none;
  }
  .MapCanvas:not(.Connecting) .Node:hover > .Port,
  .MapCanvas:not(.Connecting) .Node:focus-within > .Port {
    opacity: 1;
  }
  .Port.Out {
    right: -6px;
  }
  .Port.In {
    left: -6px;
  }
  [data-side="left"] > .Port.Out {
    right: auto;
    left: -6px;
  }
  [data-side="left"] > .Port.In {
    left: auto;
    right: -6px;
  }
  .RootPort {
    top: calc(50% - 6px);
    bottom: auto;
    border-color: var(--border-default);
  }
  .RootPort.PortLeft {
    right: auto;
    left: -7px;
  }
  .RootPort.PortRight {
    right: -7px;
  }
  .Links path.Rubber {
    fill: none;
    stroke: var(--theme-color-Primary-main);
    stroke-width: 2;
    stroke-dasharray: 6 4;
  }
  .Node.DropTarget {
    outline: 2px solid var(--theme-color-Primary-main);
    outline-offset: 2px;
  }
  .MapCanvas.Connecting {
    cursor: crosshair;
  }
  .Confirm {
    position: fixed;
    z-index: 20;
    max-width: 22rem;
    padding: var(--sp2) var(--sp3);
    border: 1px solid var(--border-default);
    border-radius: var(--shape-sm);
    background-color: var(--canvas-overlay, var(--canvas-subtle));
    box-shadow: 0 4px 16px rgb(0 0 0 / 30%);
    font-size: var(--font-label-md);
    transform: translate(-50%, 8px);
  }
  .Confirm.Above {
    transform: translate(-50%, calc(-100% - 8px));
  }
  .Confirm p {
    margin: 0 0 var(--sp2);
  }
  .ConfirmActions {
    display: flex;
    justify-content: flex-end;
    gap: var(--sp2);
  }
  .Node.Unmatched {
    opacity: 0.4;
  }
  /* 子孫にも一致が無い枝（「薄くする」のとき）は、もっと薄く。 */
  .Node.NoMatch {
    opacity: 0.2;
  }
  .Node.Unmatched:hover,
  .Node.Unmatched:focus-within {
    opacity: 0.8;
  }
  .Badge.Match {
    background-color: color-mix(in srgb, var(--theme-color-Primary-main) 18%, transparent);
    color: var(--theme-color-Primary-main);
  }
  .Swatch {
    width: 10px;
    height: 10px;
    border-radius: 2px;
  }
  .BarButton {
    min-height: var(--tap-min);
    padding: 0 var(--sp2);
    border: 1px solid var(--border-default);
    border-radius: var(--shape-sm);
    background: transparent;
    color: var(--fg-default);
    font: inherit;
    cursor: pointer;
  }
  .BarButton:hover,
  .NodeName:hover,
  .Toggle:hover {
    background-color: var(--hover-bg);
  }
  .BarButton:focus-visible,
  .NodeName:focus-visible,
  .Toggle:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 1px;
  }
  .MapCanvas {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: var(--sp3);
    cursor: grab;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  /* 中央に根、左右に 1 段目。広いときは中央に寄せる。 */
  .Stage {
    position: relative;
    display: flex;
    align-items: center;
    flex: none;
    width: max-content;
    min-width: 100%;
    min-height: 100%;
    justify-content: center;
    gap: 36px;
  }
  .Links {
    position: absolute;
    top: 0;
    left: 0;
    overflow: visible;
    pointer-events: none;
  }
  .Links path {
    fill: none;
    stroke-linecap: round;
    opacity: 0.85;
  }
  .Side {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .SideLeft {
    align-items: flex-end;
  }
  .SideRight {
    align-items: flex-start;
  }
  .Branch {
    display: flex;
    align-items: center;
    padding: 3px 0;
  }
  .LeftBranch {
    flex-direction: row-reverse;
  }
  .Kids {
    display: flex;
    flex-direction: column;
    margin-left: 32px;
  }
  .LeftBranch > .Kids {
    align-items: flex-end;
    margin-right: 32px;
    margin-left: 0;
  }
  /* ノード: 枠ではなく、枝の色の線（下の縁）の上の文字。 */
  .Node {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
    padding: 0 2px;
    border-bottom: 2px solid var(--branch, var(--border-default));
    border-radius: var(--shape-xs) var(--shape-xs) 0 0;
  }
  .Node.Top {
    border-bottom-width: 3px;
    font-weight: 600;
  }
  /* 多親の 2 か所目・循環の印。小さく、点線の下線。 */
  .Node.Stub {
    border-bottom-style: dashed;
    border-bottom-width: 1px;
    opacity: 0.85;
  }
  .Node.Stub .NodeName {
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
  }
  .Node.Stub[data-kind="cycle"] {
    border-bottom-color: var(--theme-color-Warning-main);
  }
  .StubMark {
    flex: none;
  }
  .Node.More {
    border-bottom: 1px dotted var(--branch, var(--border-default));
  }
  .Node.More .NodeName {
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
  }
  .Links path.Cross {
    stroke-dasharray: 4 4;
    opacity: 0.7;
  }
  .Node:global(.Flash) {
    animation: overview-flash 1.2s ease-out;
  }
  @keyframes overview-flash {
    0%,
    40% {
      background-color: color-mix(in srgb, var(--theme-color-Warning-main) 45%, transparent);
    }
    100% {
      background-color: transparent;
    }
  }
  .Trail {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px var(--sp1);
    padding: var(--sp1) var(--sp3);
    border-bottom: 1px solid var(--border-muted);
    font-size: var(--font-label-md);
  }
  .TrailSep,
  .OtherLabel {
    color: var(--fg-muted);
  }
  .OtherParents {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp1);
    margin-left: var(--sp3);
  }
  .TrailItem {
    min-height: calc(var(--tap-min) - 6px);
    padding: 0 var(--sp1);
    border: 0;
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--theme-color-Primary-main);
    font: inherit;
    cursor: pointer;
  }
  .TrailItem:hover {
    background-color: var(--hover-bg);
  }
  .TrailItem:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .Node.Selected {
    background-color: color-mix(
      in srgb,
      var(--branch, var(--theme-color-Primary-main)) 22%,
      transparent
    );
  }
  .RootNode {
    padding: 6px 14px;
    border: 2px solid var(--border-default);
    border-radius: 999px;
    background-color: var(--canvas-subtle);
    font-weight: 700;
    flex-direction: column;
    gap: 4px;
  }
  .RootNode.Selected {
    border-color: var(--theme-color-Primary-main);
  }
  .NodeName {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    min-height: var(--tap-min);
    padding: 0 2px;
    border: 0;
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--fg-default);
    font: inherit;
    font-size: var(--font-label-md);
    line-height: 1.25;
    text-align: left;
    cursor: pointer;
  }
  .RootNode .NodeName {
    font-size: var(--font-body-md);
  }
  .NameText {
    max-width: 12rem;
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow-wrap: anywhere;
  }
  .StatusDot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background-color: var(--border-default);
  }
  .Node[data-status="Open"] .StatusDot {
    background-color: var(--theme-color-Primary-main);
  }
  .Node[data-status="In Progress"] .StatusDot {
    background-color: var(--theme-color-Info-main);
  }
  .Node[data-status="Pending"] .StatusDot {
    background-color: var(--theme-color-Warning-main);
  }
  .Node[data-status="Completed"] .StatusDot,
  .Node[data-status="Canceled"] .StatusDot {
    background-color: var(--theme-color-Success-main);
  }
  .Badge {
    flex: none;
    padding: 0 4px;
    border-radius: 999px;
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
    font-weight: 400;
    line-height: 1.4;
    white-space: nowrap;
  }
  .Badge.Warn {
    background-color: color-mix(in srgb, var(--theme-color-Warning-main) 18%, transparent);
    color: var(--theme-color-Warning-main);
  }
  /* 子孫の状態の内訳（畳んだ枝と根）。 */
  .Breakdown {
    display: flex;
    flex: none;
    width: 2.5rem;
    height: 4px;
    overflow: hidden;
    border-radius: 2px;
    background-color: var(--border-muted);
  }
  .RootNode .Breakdown {
    width: 100%;
    min-width: 3rem;
  }
  .Segment {
    flex-basis: 0;
    min-width: 2px;
  }
  [data-segment="done"] {
    background-color: var(--theme-color-Success-main);
  }
  [data-segment="doing"] {
    background-color: var(--theme-color-Info-main);
  }
  [data-segment="waiting"] {
    background-color: var(--theme-color-Warning-main);
  }
  [data-segment="rest"] {
    background-color: color-mix(in srgb, var(--fg-muted) 55%, transparent);
  }
  .Toggle {
    flex: none;
    min-width: var(--tap-min);
    min-height: calc(var(--tap-min) - 6px);
    padding: 0 4px;
    border: 1px solid color-mix(in srgb, var(--branch, var(--border-default)) 60%, transparent);
    border-radius: 999px;
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    font-size: var(--font-label-sm);
    font-weight: 400;
    white-space: nowrap;
    cursor: pointer;
  }
</style>
