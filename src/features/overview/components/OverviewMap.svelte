<script>
  import { MENU_ICON } from "@features/tasks/utils/menu_icons";
  import { listNodeMenu } from "@features/tasks/utils/list_node_menu";
  import { openHistoryView } from "@features/history/stores/history";
  import PlaceMark from "@features/tasks/components/PlaceMark.svelte";
  import CloseButton from "@lib/primitives/CloseButton.svelte";
  import { getContext, onDestroy, onMount, tick, untrack } from "svelte";
  import { TREEGRID_APPLICATION } from "@features/workspace/application/treegrid";
  import {
    buildOverview,
    expandLevel,
    isAncestor,
    visibleCount,
    OVERVIEW_CHILD_LIMIT,
    OVERVIEW_ROOT_LIMIT,
    OVERVIEW_MAX_DEPTH,
  } from "@features/overview/utils/overview";
  import { isoDate } from "@lib/utils/datetime_shortcuts";
  import { statusLabel } from "@lib/utils/status_labels";
  import { showNotice } from "@stores/notice";
  import { userErrorMessage } from "@lib/utils/error_messages";
  import { tooltip } from "@lib/actions";
  import { map_filter_mode } from "@features/overview/stores/map_filter_mode";
  import { map_layout } from "@features/overview/stores/map_layout";
  import { table_selected_id } from "@stores";
  import {
    active_row_path,
    pending_rename_id,
    selected_ids,
    selectOnly,
    show_completed,
    toggleSelection,
  } from "@stores/ui";
  import { map_trail } from "@features/overview/stores/map_trail";
  import { inbox_count } from "@features/inbox/stores/inbox";
  import {
    filterMatchStates,
    hasActiveFilter,
    NO_STATUS,
  } from "@features/tasks/utils/tree_control";
  import { filter } from "@features/search/stores/search";
  import { applied_filter } from "@features/search/stores/body_search";
  import SearchBox from "@lib/primitives/SearchBox.svelte";
  import ActiveFilterBar from "@features/search/components/ActiveFilterBar.svelte";
  import DateRangePanel from "@features/search/components/DateRangePanel.svelte";
  import TaskMenu from "@features/tasks/components/TaskMenu.svelte";
  import Dialog from "@lib/primitives/Dialog.svelte";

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
  /** 一覧のツリー（隠れていても描いたまま）。移動・アーカイブ・貼り付けなどを一覧と同じ確認で頼む。 */
  let { tree: listTree = null } = $props();
  const application = getContext(TREEGRID_APPLICATION);
  const records = application.records;
  const scope = application.scope;
  const copied = application.copied;
  const knowledgeStore = application.knowledgeId;

  let expanded = $state(new Set());
  /** ノードごとの、出す子の数（「ほか N 件」で増やす）。 */
  let limits = $state(new Map());
  /** マップで足したノード。条件や子の数に関わらず出す（名前をその場で入れるため）。 */
  let pinned = $state(new Set());
  /** いまマップで足している先（足したノードが見えないとき、ここを中心にする）。 */
  let addingUnder = null;
  let scopeRoot = $derived(
    $scope || Object.values($records ?? {}).find((record) => !record.parents?.length)?.id
  );
  /**
   * たどった道（範囲の根の次から、最後が中心）。範囲ごとに持ち、ページの履歴にも積む
   * （戻る・進むで中心の移動を行き来できる）。
   */
  let trail = $derived($map_trail.scope === scopeRoot ? $map_trail.trail : []);
  function setTrail(next) {
    map_trail.set({ scope: scopeRoot, trail: next });
  }
  // ── 絞り込みは一覧と同じもの（`filter`）を使う。一覧で掛けた条件はマップにも効き、
  //    マップで掛けた条件は一覧にも効く。帯（ActiveFilterBar）でまとめて外せる。 ──
  /** 凡例の区分と、それに当たるステータス（凡例を押すと、その区分の状態で絞る）。 */
  const BUCKET_STATUSES = {
    done: ["Completed", "Canceled"],
    doing: ["In Progress"],
    waiting: ["Pending"],
    rest: [NO_STATUS, "Undefined", "Open"],
  };
  const lower = (values) => (values ?? []).map((value) => String(value).toLowerCase());
  /** 区分のステータスがすべて絞り込みに入っているか。 */
  const bucketOn = (key) => {
    const current = new Set(lower($filter.status));
    return BUCKET_STATUSES[key].every((status) => current.has(status.toLowerCase()));
  };
  function toggleStatus(key) {
    const wanted = BUCKET_STATUSES[key];
    const on = bucketOn(key);
    filter.update((value) => {
      const current = (value.status ?? []).filter(
        (status) => !wanted.some((item) => item.toLowerCase() === String(status).toLowerCase())
      );
      return { ...value, status: on ? current : [...current, ...wanted] };
    });
  }
  /** 期限日で絞る（一覧の「期限日」の列の絞り込みと同じもの・同じ部品）。 */
  let dueAnchor = $state(null);
  let dueRange = $derived($filter["due date"] ?? []);
  function setDueRange({ from, to }) {
    filter.update((value) => {
      const next = { ...value };
      if (!from && !to) delete next["due date"];
      else next["due date"] = [from, to];
      return next;
    });
  }
  let filtering = $derived(hasActiveFilter($applied_filter.filter));
  /**
   * 一覧（ツリー）と同じ当たり方でノードが当たるかを見る。名前・文字で合ったノードの子孫も
   * 合う扱い（一覧と同じ `filterMatchStates`）。本文は「本文」を入れたときだけ見る。
   */
  const projectTree = application.tree;
  let matchStates = $derived(
    filtering
      ? filterMatchStates(
          $projectTree?.data,
          $applied_filter.filter,
          undefined,
          $applied_filter.bodyHits
        )
      : null
  );
  let predicate = $derived(
    matchStates ? (/** @type {string} */ id) => matchStates.get(id) === "match" : undefined
  );
  map_filter_mode.load();
  map_layout.load();
  let today = isoDate(new Date());
  // 消えたノードは道から外す。
  let path = $derived(
    [scopeRoot, ...trail].filter((id, index) => id && (index === 0 || $records?.[id]))
  );
  let rootId = $derived(path[path.length - 1]);
  /**
   * 中心ごとに、開いた枝と「ほか N 件」の続きを覚える。中心を移したら、その中心の分を
   * 出す（前の中心で開いた枝が、新しい中心の下で勝手に開いて見えないように）。
   */
  const memory = new Map();
  let lastRoot;
  $effect.pre(() => {
    const id = rootId;
    if (id === lastRoot) return;
    untrack(() => {
      if (lastRoot) memory.set(lastRoot, { expanded, limits });
      const saved = memory.get(id);
      expanded = saved?.expanded ?? new Set();
      limits = saved?.limits ?? new Map();
    });
    lastRoot = id;
  });
  let tree = $derived(
    rootId
      ? buildOverview($records ?? {}, rootId, expanded, today, {
          limits,
          predicate,
          prune: $map_filter_mode !== "dim",
          hideSettled: !$show_completed,
          pinned,
        })
      : null
  );
  const tip = (content) => ({
    content,
    color: "var(--on-theme-tooltip-fg)",
    backgroundColor: "var(--on-theme-tooltip-bg)",
    force: true,
  });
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
  /**
   * 36 色。色相環を 10 度刻み（鮮やかさ・明るさは一定。ダーク・ライトのどちらでも線として
   * 見える明るさ）。
   */
  const PALETTE = Array.from({ length: 36 }, (_, step) => `hsl(${step * 10} 72% 56%)`);

  /**
   * 1 段目の枝の色。並び順ではなくノードの id から決める（ノードを足しても、ほかの枝の
   * 色が変わらない）。同じ色がぶつかったら、空いている次の色にする。
   */
  const hashOf = (value) => {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i += 1) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  };
  function branchColors(children) {
    const used = new Set();
    return children.map((child) => {
      let index = hashOf(child.id) % PALETTE.length;
      // ぶつかったら、色相の離れた色へ飛ぶ（36 と互いに素な 13 ずつ = 130 度）。
      for (let step = 0; step < PALETTE.length && used.has(index); step += 1)
        index = (index + 13) % PALETTE.length;
      if (used.size < PALETTE.length) used.add(index);
      return PALETTE[index];
    });
  }

  /**
   * 1 段目を左右に振り分ける。並びはそのままに、見えている数が釣り合うように前から順に
   * 右・左へ置く（同じなら右）。「右だけ」ならすべて右。
   */
  let sides = $derived.by(() => {
    const right = [];
    const left = [];
    let rightWeight = 0;
    let leftWeight = 0;
    const colors = branchColors(tree?.children ?? []);
    (tree?.children ?? []).forEach((child, index) => {
      const item = { node: child, color: colors[index] };
      const weight = visibleCount(child);
      if ($map_layout === "right" || rightWeight <= leftWeight) {
        right.push(item);
        rightWeight += weight;
      } else {
        left.push(item);
        leftWeight += weight;
      }
    });
    return { right, left };
  });

  function toggle(id, key) {
    const next = new Set(expanded);
    const opening = !next.has(id);
    if (opening) next.add(id);
    else next.delete(id);
    expanded = next;
    // 開いた子が視野の外（狭いペインでは右や下にはみ出しやすい）なら、見えるところまで動かす。
    if (opening && key) void tick().then(() => showBranch(key));
  }
  /**
   * 枝（そのノードと、開いた子）が視野に入るよう、足りないぶんだけ動かす。
   * 入りきらないときは、ノードと最初の子が見える側（外側の端）に合わせる。
   */
  function showBranch(key) {
    if (!canvas || !stage) return;
    const own = stage.querySelector(`[data-key="${CSS.escape(key)}"]`);
    if (!own) return;
    const children = [...stage.querySelectorAll(`[data-parent-key="${CSS.escape(key)}"]`)];
    if (!children.length) return;
    const rects = [own, ...children].map((element) => element.getBoundingClientRect());
    const box = {
      left: Math.min(...rects.map((r) => r.left)),
      right: Math.max(...rects.map((r) => r.right)),
      top: Math.min(...rects.map((r) => r.top)),
      bottom: Math.max(...rects.map((r) => r.bottom)),
    };
    const view = canvas.getBoundingClientRect();
    const margin = 16;
    const shift = (low, high, viewLow, viewHigh, preferLow) => {
      if (high - low + 2 * margin > viewHigh - viewLow)
        return preferLow ? low - (viewLow + margin) : high - (viewHigh - margin);
      if (low < viewLow + margin) return low - (viewLow + margin);
      if (high > viewHigh - margin) return high - (viewHigh - margin);
      return 0;
    };
    // 左へ広がる枝は右端（ノード側）、右へ広がる枝は左端（ノード側）を優先して残す。
    const ownRect = own.getBoundingClientRect();
    const growsLeft = box.left < ownRect.left - 1;
    const dx = shift(box.left, box.right, view.left, view.right, !growsLeft);
    const dy = shift(box.top, box.bottom, view.top, view.bottom, true);
    // 中心を置き直すとき（centerRoot）と同じく、すぐに動かす（ドラッグの途中で位置がずれない）。
    if (dx) canvas.scrollLeft += dx;
    if (dy) canvas.scrollTop += dy;
  }
  /** 開いている枝をすべて閉じる / 見えている枝を 1 段ずつ開く（多すぎるときは途中まで）。 */
  // まとめて開く・畳むと形が大きく変わるので、中心を視野の真ん中へ戻す（スクロールバーが
  // 無いので、見失わないように）。
  function collapseAll() {
    expanded = new Set();
    limits = new Map();
    centerRoot();
  }
  function expandVisible() {
    if (!tree) return;
    const result = expandLevel(tree, expanded);
    expanded = result.expanded;
    centerRoot();
    if (result.stopped)
      showNotice(
        "多いので、ここまで開きました。深い所は、ダブルクリックでそのノードを中心にして見てください"
      );
    else if (!result.added)
      showNotice(
        "ここで開けるのはここまでです。先は、ダブルクリックでそのノードを中心にして見てください"
      );
  }
  /** 開ける深さまで、すべて開く（見えるノードが多すぎるときは途中まで）。 */
  function expandAll() {
    if (!tree) return;
    let next = expanded;
    let stopped = false;
    for (let round = 0; round < 10; round += 1) {
      const current = buildOverview($records ?? {}, rootId, next, today, {
        limits,
        predicate,
        prune: $map_filter_mode !== "dim",
        hideSettled: !$show_completed,
      });
      if (!current) break;
      const result = expandLevel(current, next, { budget: 600 });
      next = result.expanded;
      if (result.stopped) {
        stopped = true;
        break;
      }
      if (!result.added) break;
    }
    expanded = next;
    centerRoot();
    if (stopped)
      showNotice("多いので、ここまで開きました。深い所は、ダブルクリックで中心にして見てください");
  }
  function showMore(node) {
    const base = node.depth === 0 ? OVERVIEW_ROOT_LIMIT : OVERVIEW_CHILD_LIMIT;
    limits = new Map(limits).set(node.id, (limits.get(node.id) ?? base) + base);
  }
  /** そのノードを中心にする。道にあればそこまで戻る。 */
  function focus(id) {
    const at = path.indexOf(id);
    setTrail(at >= 0 ? path.slice(1, at + 1) : [...path.slice(1), id]);
  }

  async function open(id) {
    // 一覧・カラムと同じく、絞り込みのまま開ける（一覧で見えないときだけ外す）。
    const outcome = await application.navigateToNode(id, { clearFilters: "ifHidden" });
    if (outcome?.error) showNotice(outcome.error);
  }
  /**
   * 一覧から切り替えたとき、一覧で選んでいたノードを見せる。範囲の中心から開ける深さに
   * あれば、そこまでの枝を開く。深ければ、その親を中心にする。見える位置へ寄せて光らせる。
   */
  onMount(() => {
    const id = $table_selected_id;
    const ids = ($active_row_path || "").split("/").filter(Boolean);
    if (!id || ids.at(-1) !== id || ids[0] !== scopeRoot || ids.length < 2) return;
    const depth = ids.length - 1;
    const near = depth <= OVERVIEW_MAX_DEPTH;
    setTrail(near ? [] : ids.slice(1, -1));
    void tick().then(() => {
      if (near) expanded = new Set([...expanded, ...ids.slice(1, -1)]);
      pinned = new Set(pinned).add(id);
      showOnCenter = id;
      centerRoot();
      // 中心を移したときは並べ直しが後から来るので、落ち着いてからもう一度寄せる。
      // 開いたばかりのときは文字の読み込みなどで並びが遅れて動くので、少し後にもう一度見る
      // （見えていれば何もしない）。
      const again = () => {
        const element = stage?.querySelector(`.Node:not(.Stub)[data-node-id="${id}"]`);
        if (element) revealWithParent(element);
      };
      requestAnimationFrame(() => requestAnimationFrame(again));
      setTimeout(again, 250);
    });
  });
  /** 要素がマップの視野にすっかり入っているか。 */
  function inView(element) {
    const a = canvas.getBoundingClientRect();
    const b = element.getBoundingClientRect();
    return b.left >= a.left && b.right <= a.right && b.top >= a.top && b.bottom <= a.bottom;
  }
  /**
   * 選んだノードを、親と一緒に見える位置へ寄せる（一覧から切り替えたとき）。ノードだけを
   * 真ん中にすると、狭いペインでは親の名前が左で切れて、どこにあるのか分からなかった。
   * 親と並べて収まらないときは、ノードだけを真ん中へ。
   */
  function revealWithParent(element) {
    const parentKey = element.dataset.parentKey;
    const parent = parentKey
      ? stage?.querySelector(`.Node[data-key="${CSS.escape(parentKey)}"]`)
      : null;
    if (inView(element) && (!parent || inView(parent))) return;
    const a = canvas.getBoundingClientRect();
    const b = element.getBoundingClientRect();
    const p = parent?.getBoundingClientRect();
    const left = p ? Math.min(p.left, b.left) : b.left;
    const right = p ? Math.max(p.right, b.right) : b.right;
    if (right - left > a.width - 32) {
      centerOn(element);
      return;
    }
    canvas.scrollLeft += (left + right) / 2 - (a.left + a.width / 2);
    canvas.scrollTop += b.top + b.height / 2 - (a.top + a.height / 2);
  }
  function centerOn(element) {
    const a = canvas.getBoundingClientRect();
    const b = element.getBoundingClientRect();
    canvas.scrollLeft += b.left + b.width / 2 - (a.left + a.width / 2);
    canvas.scrollTop += b.top + b.height / 2 - (a.top + a.height / 2);
  }
  /** 一覧から切り替えた直後に見せるノード。木をふつうに置いて、見えなければ真ん中へ寄せる。 */
  let showOnCenter = null;
  function flash(element) {
    element.classList.remove("Flash");
    void element.offsetWidth;
    element.classList.add("Flash");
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
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        zoomTo(zoom * Math.exp(-event.deltaY * 0.002), { x: event.clientX, y: event.clientY });
        return;
      }
      // スクロールバーは出さず、ホイールで視野を動かす（Shift で左右）。
      const dx = event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX;
      const dy = event.shiftKey && !event.deltaX ? 0 : event.deltaY;
      canvas.scrollLeft += dx;
      canvas.scrollTop += dy;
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

  // ── ノードのメニュー・名前の変更・追加 ──────────────────────────────
  let menu = $state(null);
  let renaming = $state(null);
  let renameText = $state("");
  let renameInput = $state();
  let confirmDelete = $state(null);
  /** 置き場所（key）→ 表示している親の id。 */
  const parentIdOf = (parentKey) =>
    parentKey ? stage?.querySelector(`[data-key="${parentKey}"]`)?.dataset.nodeId : undefined;
  /** 置き場所の印（一覧の行と同じ決め方。親はアーカイブしたものを数えない）。 */
  /** 名前のボタンの説明に添える、置き場所の印の意味（印は読み上げでは隠している）。 */
  function placeNote(node) {
    const mark = placeMarkOf(node);
    if (mark.kind === "shared")
      return `同じノードが${mark.places.length}か所にあります: ${mark.places.join(" / ")}`;
    return mark.kind === "knowledge" ? "ナレッジの置き場所" : "";
  }
  /** @returns {{ kind: "shared" | "inbox" | "knowledge" | "none", places?: string[] }} */
  function placeMarkOf(node) {
    if (node.parentCount > 1) {
      const parents = ($records?.[node.id]?.parents ?? []).filter(
        (parent) => !parent.archived && $records?.[parent.id] && !$records[parent.id].archived
      );
      return {
        kind: "shared",
        places: parents.map((parent) => $records?.[parent.id]?.name || "（名前なし）"),
      };
    }
    if (application.isInbox?.(node.id)) return { kind: "inbox" };
    if ($knowledgeStore && $knowledgeStore === node.id) return { kind: "knowledge" };
    return { kind: "none" };
  }
  // ── キーで動く・操作する（一覧・カラムと同じキー） ──
  /** そのノードの名前のボタンへフォーカスを移し、選ぶ（詳細に出す）。見えなければ寄せる。 */
  function moveTo(element) {
    const button = element?.querySelector(":scope > .NodeName");
    if (!button) return false;
    const idPath = idPathOf(element.dataset.key);
    selectOnly(element.dataset.nodeId, idPath);
    active_row_path.set(idPath);
    button.focus({ preventScroll: true });
    if (!inView(element)) centerOn(element);
    return true;
  }
  const cards = (selector) => [...(stage?.querySelectorAll(selector) ?? [])];
  /** 子の札（`side` を渡すと、中心の左右どちらかだけ）。 */
  const childCards = (key, side) =>
    cards(`.Node:not(.Stub)[data-parent-key="${CSS.escape(key)}"]`).filter(
      (element) => !side || element.dataset.side === side
    );
  /**
   * 矢印: 中心から外へ向かう向きで子へ、中心へ向かう向きで親へ（右の枝は →、左の枝は ←）。
   * ↑↓ で同じ親の隣へ。閉じた枝の外向きは開いてから子へ。
   */
  async function navigate(event, node, parentKey, side) {
    const element = event.currentTarget.closest(".Node");
    const key = element?.dataset.key;
    if (!key) return false;
    const isRoot = key === "root";
    const outward = isRoot
      ? { ArrowRight: "right", ArrowLeft: "left" }[event.key]
      : (side === "left" ? "ArrowLeft" : "ArrowRight") === event.key
        ? side
        : null;
    const inward = !isRoot && (side === "left" ? "ArrowRight" : "ArrowLeft") === event.key;
    if (outward) {
      let children = childCards(key, isRoot ? outward : undefined);
      if (!children.length && node.childCount && !node.expanded) {
        toggle(node.id, node.key);
        await tick();
        children = childCards(key);
      }
      return moveTo(children[0]);
    }
    if (inward) return moveTo(stage?.querySelector(`[data-key="${CSS.escape(parentKey)}"]`));
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      if (isRoot) return false;
      const siblings = childCards(parentKey, parentKey === "root" ? side : undefined);
      const at = siblings.indexOf(element);
      return moveTo(siblings[at + (event.key === "ArrowDown" ? 1 : -1)]);
    }
    return false;
  }
  /**
   * キーで消したあと、フォーカスを一覧が選び直したノード（隣）へ戻す（一覧・カラムと同じ。
   * 何もしないと通知へ落ちて、続けて矢印で動けなかった）。確かめるダイアログが出たら触らない。
   */
  async function refocusAfterRemoval(id) {
    for (let i = 0; i < 40; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      if (stage?.querySelector(`.Node:not(.Stub)[data-node-id="${CSS.escape(id)}"]`)) continue;
      await tick();
      const next = stage?.querySelector(
        `.Node:not(.Stub)[data-node-id="${CSS.escape($table_selected_id ?? "")}"] > .NodeName`
      );
      next?.focus({ preventScroll: true });
      return;
    }
  }
  /** 一覧と同じ操作のキー。F2 で名前、Delete でアーカイブ、Ctrl+C/X/V、Ctrl+Enter、Ctrl+Shift+N、メニューキー。 */
  async function onNodeKey(event, node, parentKey, side) {
    if (event.isComposing || renaming) return;
    const ctrl = event.ctrlKey || event.metaKey;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const element = event.currentTarget.closest(".Node");
    const target = { id: node.id, path: idPathOf(element?.dataset.key ?? "root") };
    const isRoot = !parentKey;
    let run = null;
    if (key.startsWith("Arrow") && !ctrl && !event.altKey) {
      event.preventDefault();
      await navigate(event, node, parentKey, side);
      return;
    }
    if (key === "F2" && !isRoot) run = () => startRename(node.id);
    else if ((key === "Delete" || (key === "Backspace" && ctrl)) && !isRoot)
      run = async () => {
        listTree?.runNodeAction("deleteTask", target);
        await refocusAfterRemoval(node.id);
      };
    else if (ctrl && !event.shiftKey && key === "c")
      run = () => listTree?.runNodeAction("copyTask", target);
    else if (ctrl && !event.shiftKey && key === "x" && !isRoot)
      run = () => listTree?.runNodeAction("cutTask", target);
    else if (ctrl && !event.shiftKey && key === "v")
      run = () => listTree?.runNodeAction("pasteTask", target);
    else if (ctrl && key === "Enter") run = () => addNode(node.id, "append");
    else if (ctrl && event.shiftKey && key === "n" && !isRoot)
      run = () => addNode(node.id, "insert_after", parentIdOf(parentKey));
    else if (key === "ContextMenu" || (key === "F10" && event.shiftKey)) {
      const rect = event.currentTarget.getBoundingClientRect();
      run = () => openMenu(event, node, parentKey, rect);
    }
    if (!run) return;
    event.preventDefault();
    event.stopPropagation();
    await run();
  }
  /** マップのノードの、一覧での経路（範囲の根から。一覧の操作に渡す）。 */
  function idPathOf(key) {
    const ids = [];
    for (let at = key; at; ) {
      const element = stage?.querySelector(`[data-key="${CSS.escape(at)}"]`);
      if (!element?.dataset.nodeId) break;
      ids.unshift(element.dataset.nodeId);
      at = element.dataset.parentKey;
    }
    return [...path.slice(0, -1), ...ids].join("/");
  }
  function openMenu(event, node, parentKey, at) {
    const rect = at ?? event.currentTarget.getBoundingClientRect();
    const parentId = parentKey ? parentIdOf(parentKey) : undefined;
    const isRoot = !parentKey;
    const record = $records?.[node.id];
    const knowledgeId = $knowledgeStore ?? null;
    // 一覧の行・カラムと同じメニュー（list_node_menu.ts）。マップだけの「中心にする」を足す。
    const items = listNodeMenu({
      id: node.id,
      archived: Boolean(record?.archived),
      protectedNode: Boolean(application.isProtected?.(node.id)) || isRoot,
      selectedIds: $selected_ids,
      isToday: Boolean(record?.today),
      knowledgeId,
      inKnowledge: Boolean(record?.parents?.some((parent) => parent.id === knowledgeId)),
      parentCount: parentId ? node.parentCount : 0,
      hasClipboard: $copied.length > 0,
      renameShortcut: "F2",
      view: isRoot
        ? []
        : [
            {
              title: "中心にする",
              action: "center",
              shortcut: "ダブルクリック",
              icon: MENU_ICON.center,
            },
          ],
    });
    const nodeKey = parentKey
      ? stage?.querySelector(
          `[data-parent-key="${CSS.escape(parentKey)}"][data-node-id="${CSS.escape(node.id)}"]`
        )?.dataset.key
      : "root";
    menu = {
      node,
      parentId,
      target: { id: node.id, path: idPathOf(nodeKey ?? "root") },
      items,
      // メニューの幅（約 14rem）が右に収まらなければ、ボタンの右端にそろえて左へ開く。
      position:
        rect.left + 224 > window.innerWidth
          ? { x: rect.right, y: rect.bottom + 2, position: "left" }
          : { x: rect.left, y: rect.bottom + 2, position: "right" },
    };
  }
  async function onMenuAction({ action }) {
    const current = menu;
    menu = null;
    if (!current) return;
    const { node, parentId, target } = current;
    if (action === "rename") startRename(node.id);
    else if (action === "addChild") await addNode(node.id, "append");
    else if (action === "addBelow") await addNode(node.id, "insert_after", parentId);
    else if (action === "center") focus(node.id);
    // 移動・アーカイブ・削除・切り取り・コピー・貼り付けは、一覧と同じ確認・ダイアログで。
    else if (listTree?.runNodeAction(action, target)) return;
    // 一覧が無いとき（部品だけで描いたとき）は、ここで行う。
    else if (action === "deleteTask") await application.archiveWithNotice([node.id]);
    else if (action === "permanentDeleteTask") confirmDelete = node;
    else if (action === "setToday") await application.setToday([node.id], true);
    else if (action === "unsetToday") await application.setToday([node.id], false);
    else if (action === "addToKnowledge") await application.addToKnowledge([node.id]);
    else if (action === "openWindow") application.openDetail(node.id, node.name, target.path);
    else if (action === "showHistory") openHistoryView(node.id);
    else if (action === "openAttachmentsFolder")
      await Promise.resolve(application.openAssetFolder(node.id)).catch((error) =>
        showNotice(userErrorMessage(error))
      );
    else if (action === "detach")
      await application.connect(
        { childId: node.id, removeParentId: parentId },
        `「${node.name}」を「${nameOf(parentId)}」から外しました`
      );
  }
  /**
   * ノードを足して、そのまま名前を入れる。`insert_after` は表示している親の下で、
   * そのノードのすぐ後ろ。足した先の枝は開く。
   */
  async function addNode(id, mode, parentId) {
    const openUnder = mode === "append" ? id : parentId;
    if (openUnder && openUnder !== rootId) expanded = new Set(expanded).add(openUnder);
    addingUnder = openUnder ?? rootId;
    await application.add(id, mode, parentId ? `${parentId}/${id}` : id);
  }
  /**
   * 足したノードが見えていないとき（子の数の上限・絞り込み・開ける深さの外）に出す。
   * 足した先が開ける深さの端なら、そこを中心にする。
   */
  function revealAdded(id) {
    const under = addingUnder;
    addingUnder = null;
    pinned = new Set(pinned).add(id);
    if (!tree || under === rootId) return;
    const chain = (node, trail) => {
      if (node.id === under) return trail;
      for (const child of node.children) {
        const found = chain(child, [...trail, child.id]);
        if (found) return found;
      }
      return null;
    };
    const found = chain(tree, []);
    const target = found && findNode(tree, under);
    if (found && target?.deep) setTrail([...path.slice(1), ...found]);
  }
  function findNode(node, id) {
    if (node.id === id) return node;
    for (const child of node.children) {
      const hit = findNode(child, id);
      if (hit) return hit;
    }
    return null;
  }
  function startRename(id) {
    renaming = id;
    renameText = $records?.[id]?.name ?? "";
    void tick().then(() => {
      renameInput?.focus();
      renameInput?.select();
    });
  }
  /**
   * Enter・Esc で名前の入力を終えたら、そのノードの名前のボタンへフォーカスを戻す。
   * 以前は入力欄が消えてフォーカスがページの外へ落ち、続けて押したキーが一覧や
   * 画面全体のショートカットに効いた。
   */
  async function finishRenameByKey(commit) {
    const id = renaming;
    await finishRename(commit);
    await tick();
    const card = stage?.querySelector(`.Node:not(.Stub)[data-node-id="${id}"]`);
    const target = card?.querySelector("button.NodeName") ?? card?.querySelector("button");
    target?.focus({ preventScroll: true });
  }
  async function finishRename(commit) {
    const id = renaming;
    if (!id) return;
    renaming = null;
    const value = renameText.trim();
    if (!commit) {
      // 足したばかりで名前を入れずにやめたら、足したことも取り消す。
      if (application.isFreshNode?.(id)) await application.cancelCreation(id);
      return;
    }
    if (value && value !== ($records?.[id]?.name ?? ""))
      await application.updateMany({ name: value }, [id]);
  }
  // 足したノード・プロジェクトの名前入力を、マップに出ていればここで受ける
  // （一覧は隠れているので受けない）。
  $effect(() => {
    const id = $pending_rename_id;
    if (!id || !tree) return;
    const find = (node) => node.id === id || node.children.some(find);
    if (!find(tree)) {
      // 効果の外で出す（ここで書き換えると、この効果が読み直されないことがある）。
      if (addingUnder && $records?.[id]) queueMicrotask(() => revealAdded(id));
      return;
    }
    addingUnder = null;
    pending_rename_id.set(undefined);
    startRename(id);
    void tick().then(() =>
      stage
        ?.querySelector(`[data-node-id="${id}"]`)
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
    );
  });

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
    const target = /** @type {HTMLElement | null | undefined} */ (
      document.elementFromPoint(event.clientX, event.clientY)?.closest?.(".Stage [data-node-id]")
    );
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
          message: `「${nameOf(targetId)}」は「${nameOf(nodeId)}」の祖先なので、循環になります`,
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
        showNotice(`親が 1 つだけなので外せません`);
        return;
      }
      confirmation = {
        at,
        message: `「${nameOf(nodeId)}」を「${nameOf(parentId)}」から外します`,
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
        message: `「${nameOf(targetId)}」は「${nameOf(nodeId)}」の子孫なので、循環になります`,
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
  /** 中心のノードを視野の真ん中へ（並べ終わってから）。「右だけ」なら左寄りに置く。 */
  function centerRoot() {
    tick().then(() => {
      const shown =
        showOnCenter && canvas?.querySelector(`.Node:not(.Stub)[data-node-id="${showOnCenter}"]`);
      if (shown) showOnCenter = null;
      placeRoot();
      // 見せたいノードは、木をふつうに置いたあとで視野に入っていなければ真ん中へ。
      // いきなりそのノードを真ん中にすると、木全体が収まるときでも中心が端で切れた。
      if (shown) {
        revealWithParent(shown);
        flash(shown);
      }
    });
  }
  function placeRoot() {
    const root = canvas?.querySelector('[data-key="root"]');
    if (!root) return;
    const a = canvas.getBoundingClientRect();
    const b = root.getBoundingClientRect();
    if ($map_layout === "right") {
      // 右だけ: 全体が視野に収まるなら、木全体を真ん中に（左に寄せると右が空く）。
      // 収まらないときは、中心を左端寄りに置く。
      let right = b.right;
      for (const node of canvas.querySelectorAll(".Node")) {
        right = Math.max(right, node.getBoundingClientRect().right);
      }
      const width = right - b.left;
      if (width + 48 <= a.width) canvas.scrollLeft += b.left + width / 2 - (a.left + a.width / 2);
      else canvas.scrollLeft += b.left - (a.left + 24);
    } else canvas.scrollLeft += b.left + b.width / 2 - (a.left + a.width / 2);
    canvas.scrollTop += b.top + b.height / 2 - (a.top + a.height / 2);
  }
  $effect(() => {
    const id = rootId;
    if (!canvas || !id || centeredFor === id) return;
    centeredFor = id;
    centerRoot();
  });
  // 置き方が変わったら（覚えた設定を読んだときも）、中心を置き直す。
  $effect(() => {
    void $map_layout;
    untrack(() => canvas && centerRoot());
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
      title="ドラッグで親を付け替える"
      onpointerdown={(event) => startConnect(event, "move", node.id, parentKey)}
    ></span>
    <button
      type="button"
      class="NodeName"
      title={node.cycle
        ? `${node.name}\n祖先に戻る循環。押すとそこへ移ります`
        : `${node.name}\nほかの場所にもあります。押すとそこへ移ります`}
      aria-label={`${node.name}（${node.cycle ? "循環。祖先" : "ほかの場所"}へ移る）`}
      onclick={() => reveal(node.targetKey)}
    >
      <span class="StubMark" aria-hidden="true">{node.cycle ? "↻" : "⤳"}</span>
      <span class="NameText">{node.name}</span>
    </button>
  </div>
{/snippet}

{#snippet renameField(id)}
  <input
    bind:this={renameInput}
    class="RenameInput"
    aria-label={`${nameOf(id)}の名前`}
    bind:value={renameText}
    onkeydown={(event) => {
      if (event.isComposing) return;
      if (event.key === "Enter") {
        event.preventDefault();
        void finishRenameByKey(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        void finishRenameByKey(false);
      }
    }}
    onblur={() => void finishRename(true)}
  />
{/snippet}

{#snippet menuButton(node, parentKey)}
  <button
    type="button"
    class="MenuButton"
    aria-label={`${node.name}の操作`}
    aria-haspopup="menu"
    onclick={(event) => openMenu(event, node, parentKey)}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true"
      ><circle cx="6" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle
        cx="18"
        cy="12"
        r="1.6"
      /></svg
    >
  </button>
{/snippet}

{#snippet label(node, color, parentKey, side)}
  <div
    class="Node"
    class:Top={node.depth === 1}
    class:Selected={$table_selected_id === node.id ||
      ($selected_ids.size > 1 && $selected_ids.has(node.id))}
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
      title="ドラッグで親を付け替える"
      onpointerdown={(event) => startConnect(event, "move", node.id, parentKey)}
    ></span>
    <span
      class="Port Out"
      aria-hidden="true"
      title="ドラッグで子をつなぐ"
      onpointerdown={(event) => startConnect(event, "link", node.id, null)}
    ></span>
    {#if renaming === node.id}
      <span class="StatusDot" aria-hidden="true"></span>
      {@render renameField(node.id)}
    {:else}
      <button
        type="button"
        class="NodeName"
        title={[
          node.name,
          node.status ? statusLabel(node.status) : "",
          placeNote(node),
          "押すと開く・ダブルクリックで中心に",
        ]
          .filter(Boolean)
          .join("\n")}
        onclick={(event) => {
          // Ctrl・Shift を押しながらは、一覧・カラムと同じく選択に足す・外す（一括操作の対象）。
          if (event.ctrlKey || event.metaKey || event.shiftKey) toggleSelection(node.id);
          else open(node.id);
        }}
        ondblclick={() => focus(node.id)}
        onkeydown={(event) => onNodeKey(event, node, parentKey, side)}
        onmousedown={(event) => {
          // 中ボタンの自動スクロールに入らないようにする。
          if (event.button === 1) event.preventDefault();
        }}
        onauxclick={(event) => {
          // ホイール（中ボタン）を押すと別のウィンドウで開く（一覧の行と同じ）。
          if (event.button !== 1) return;
          event.preventDefault();
          application.openDetail(node.id, node.name, "");
        }}
      >
        <span class="StatusDot" aria-hidden="true"></span>
        <!-- 置き場所の印（多親・Inbox・ナレッジ）は一覧の行と同じ部品・同じ位置。 -->
        <PlaceMark {...placeMarkOf(node)} decorative />
        <span class="NameText">{node.name}</span>
      </button>
    {/if}
    {@render menuButton(node, parentKey)}
    {#if application.isInbox?.(node.id) && $inbox_count}
      <!-- 件数はヘッダーの Inbox・カラムと同じ（マップで終わったものを隠していても、すべて数える）。 -->
      <span class="Badge" title={`未仕分け ${$inbox_count} 件`}>{$inbox_count}</span>
    {/if}
    {#if node.staleDays}
      <span class="Badge Warn" title={`${node.staleDays} 日止まっています`}>{node.staleDays}日</span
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
        title="中心にする"
        onclick={() => focus(node.id)}>中心に +{node.childCount}</button
      >
    {:else if node.childCount}
      <button
        type="button"
        class="Toggle"
        aria-expanded={node.expanded ? "true" : "false"}
        aria-label={`${node.name}の子 ${node.childCount} 件を${node.expanded ? "畳む" : "開く"}`}
        onclick={() => toggle(node.id, node.key)}
        >{node.expanded ? "−" : `+${node.childCount}`}</button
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
    <!-- 文字で絞る。一覧と同じ欄で、同じ絞り込みを書く（「すべて／タグ」「本文」も同じ）。 -->
    <div class="TextFilter">
      <SearchBox label="絞り込む" ariaLabel="マップを絞る" />
    </div>
    <!-- 凡例がそのまま、状態で絞るボタン。押すとその区分の状態で絞る（一覧のステータスの
         絞り込みと同じもの）。色の点だけにして、名前はツールチップとヘルプに置く。 -->
    <div class="Legend" role="group" aria-label="状態で絞る">
      {#each SEGMENTS as segment (segment.key)}
        <button
          type="button"
          class="LegendItem"
          aria-pressed={bucketOn(segment.key) ? "true" : "false"}
          aria-label={segment.label}
          use:tooltip={tip(`${segment.label}で絞る`)}
          onclick={() => toggleStatus(segment.key)}
          ><span class="Swatch" data-segment={segment.key}></span></button
        >
      {/each}
      <button
        type="button"
        class="MapTool"
        aria-label="期限日で絞る"
        aria-pressed={dueRange.some(Boolean) ? "true" : "false"}
        use:tooltip={tip("期限日で絞る")}
        onclick={(event) =>
          (dueAnchor = dueAnchor ? null : event.currentTarget.getBoundingClientRect())}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"
          ><rect x="4" y="5.5" width="16" height="14.5" rx="2" /><path
            d="M4 10h16M8 3.5v4M16 3.5v4"
          /></svg
        >
      </button>
    </div>
    {#if dueAnchor}
      <DateRangePanel
        column="due date"
        from={dueRange[0] ?? ""}
        to={dueRange[1] ?? ""}
        anchorRect={dueAnchor}
        onchange={setDueRange}
        onclose={() => (dueAnchor = null)}
      />
    {/if}
    <div class="Tools">
      <!-- 選んだノードを中心に（ラベルの中に出すと、選んだときに左側のラベルがずれてダブルクリックが外れる）。 -->
      {#if selectedInMap}
        <button
          type="button"
          class="MapTool"
          aria-label={`${nameOf(selectedInMap)}を中心にする`}
          use:tooltip={tip(`「${nameOf(selectedInMap)}」を中心にする`)}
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
        aria-label="完了・キャンセルを表示"
        aria-pressed={$show_completed ? "true" : "false"}
        use:tooltip={tip($show_completed ? "完了・キャンセルを隠す" : "完了・キャンセルを表示")}
        onclick={() => show_completed.set(!$show_completed)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"
          ><circle cx="12" cy="12" r="8" /><path
            d="M8.5 12.5l2.5 2.5 4.5-5"
          />{#if !$show_completed}<path d="M4 20L20 4" />{/if}</svg
        >
      </button>
      <button
        type="button"
        class="MapTool"
        aria-label="右だけに広げる"
        aria-pressed={$map_layout === "right" ? "true" : "false"}
        use:tooltip={tip($map_layout === "right" ? "左右に広げる" : "右だけに広げる")}
        onclick={() => map_layout.set($map_layout === "right" ? "both" : "right")}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"
          >{#if $map_layout === "right"}<path d="M5 12h4M9 12l10-6M9 12h10M9 12l10 6" />{:else}<path
              d="M9 12h6M15 12l5-5M15 12l5 5M9 12L4 7M9 12l-5 5"
            />{/if}</svg
        >
      </button>
      <span class="ToolSep" aria-hidden="true"></span>
      <button
        type="button"
        class="MapTool"
        aria-label="すべて開く"
        use:tooltip={tip("開ける深さまで、すべて開く")}
        onclick={expandAll}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"
          ><path d="M7 11l5 5 5-5M7 5l5 5 5-5M5 20h14" /></svg
        >
      </button>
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
          use:tooltip={tip("縮小")}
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
          use:tooltip={tip("100%")}
          onclick={() => zoomTo(1)}>{Math.round(zoom * 100)}%</button
        >
        <button
          type="button"
          class="MapTool"
          aria-label="拡大"
          use:tooltip={tip("拡大")}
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
          use:tooltip={tip("全体を収める")}
          onclick={fit}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"
            ><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" /></svg
          >
        </button>
      </div>
    </div>
  </div>
  <!-- 掛けている絞り込み（一覧と同じもの）。外す・隠す／薄くするはここで。 -->
  <ActiveFilterBar mode={map_filter_mode} />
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
      <!-- 周りに余白を取って、全体が収まっているときもつかんで動かせるようにする。 -->
      <div class="PanArea">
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
                  title="ドラッグで子をつなぐ"
                  onpointerdown={(event) => startConnect(event, "link", tree.id, null)}
                ></span>
                <span
                  class="Port Out RootPort PortRight"
                  aria-hidden="true"
                  title="ドラッグで子をつなぐ"
                  onpointerdown={(event) => startConnect(event, "link", tree.id, null)}
                ></span>
                {#if renaming === tree.id}
                  {@render renameField(tree.id)}
                {:else}
                  <button
                    type="button"
                    class="NodeName"
                    title={tree.name}
                    onclick={() => open(tree.id)}
                    onkeydown={(event) => onNodeKey(event, tree, null, undefined)}
                  >
                    <span class="NameText">{tree.name}</span>
                  </button>
                {/if}
                {@render menuButton(tree, null)}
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
      </div>
    {/if}
  </div>
  <TaskMenu
    show={Boolean(menu)}
    position={menu?.position ?? { x: 0, y: 0 }}
    menuItems={menu?.items ?? []}
    taskText={menu?.node?.name ?? ""}
    onaction={onMenuAction}
    onclose={() => (menu = null)}
  />
  <Dialog
    show={Boolean(confirmDelete)}
    toggle={() => (confirmDelete = null)}
    header="完全削除の確認"
    content={`「${confirmDelete?.name ?? ""}」を完全に削除します。子は残り、ほかに親が無いものはワークスペースのいちばん上に付け直します。「元に戻す」で戻せます。`}
    ok="完全に削除"
    danger={true}
    callback={() => {
      const target = confirmDelete;
      confirmDelete = null;
      if (target) void application.removeWithNotice({ remove: [target.id] });
    }}
  />
  {#if confirmation}
    <div
      class="Confirm"
      role="alertdialog"
      aria-label="線の変更の確かめ"
      class:Above={confirmation.at.above}
      style:left={`${confirmation.at.x}px`}
      style:top={`${confirmation.at.y}px`}
    >
      <CloseButton className="ConfirmClose" onclick={() => (confirmation = null)} />
      <p>{confirmation.message}</p>
      <!-- ほかのダイアログと同じ並び: キャンセルが左、主の操作が右（決まり H）。 -->
      <div class="ui-dialog-actions">
        <button type="button" class="ui-action" onclick={() => (confirmation = null)}
          >キャンセル</button
        >
        <button
          type="button"
          class="ui-action primary"
          bind:this={confirmButton}
          onclick={confirmConnect}>{confirmation.label}</button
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
    justify-content: center;
    min-width: calc(var(--tap-min) - 6px);
    min-height: calc(var(--tap-min) - 6px);
    padding: 0;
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
  .MapTool:hover {
    color: var(--fg-default);
  }
  .ZoomValue {
    min-width: 3.2em;
    font-size: var(--font-label-sm);
    font-variant-numeric: tabular-nums;
  }
  /* 一覧と同じ絞り込みの欄。一覧と同じく 1 行を使う（凡例・道具と並べると、語を
     入れたときに欄が折り返して高くなった）。 */
  .TextFilter {
    display: flex;
    flex: 1 1 100%;
    min-width: 0;
  }
  .TextFilter :global(> *) {
    flex: 1 1 auto;
    width: auto;
    min-width: 0;
  }
  .MapTool[aria-pressed="true"] {
    background-color: var(--hover-bg);
    color: var(--fg-default);
  }
  .MenuButton {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    padding: 0;
    border: 0;
    border-radius: var(--shape-xs);
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
    opacity: 0;
  }
  .MenuButton svg {
    width: 14px;
    height: 14px;
    fill: currentcolor;
  }
  .Node:hover > .MenuButton,
  .Node:focus-within > .MenuButton,
  .Node.Selected > .MenuButton {
    opacity: 1;
  }
  .MenuButton:hover {
    background-color: var(--hover-bg);
    color: var(--fg-default);
  }
  .MenuButton:focus-visible {
    opacity: 1;
    outline: 2px solid var(--focus-ring-color);
    outline-offset: -2px;
  }
  .RenameInput {
    min-width: 8rem;
    padding: 2px 4px;
    border: 1px solid var(--theme-color-Primary-main);
    border-radius: var(--shape-xs);
    background-color: var(--canvas-default);
    color: var(--fg-default);
    font: inherit;
    font-size: var(--font-label-md);
  }
  /* 周りの余白（全体が収まっていても、つかんで動かせる）。 */
  .PanArea {
    box-sizing: border-box;
    display: flex;
    min-width: 100%;
    min-height: 100%;
    width: max-content;
    padding: 30vh 30vw;
  }
  .ToolSep {
    width: 1px;
    height: 18px;
    margin: 0 2px;
    background-color: var(--border-muted);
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
    background-color: var(--canvas-default);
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
    box-shadow: var(--shadow-popover);
    font-size: var(--font-label-md);
    transform: translate(-50%, 8px);
  }
  .Confirm.Above {
    transform: translate(-50%, calc(-100% - 8px));
  }
  .Confirm p {
    margin: 0 0 var(--sp2);
    padding-right: var(--tap-min);
  }
  .Confirm :global(.ConfirmClose) {
    position: absolute;
    top: var(--sp1);
    right: var(--sp1);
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
    color: var(--theme-color-Primary-text);
  }
  .Swatch {
    width: 10px;
    height: 10px;
    border-radius: 2px;
  }
  .NodeName:hover,
  .Toggle:hover {
    background-color: var(--hover-bg);
  }
  .NodeName:focus-visible,
  .Toggle:focus-visible {
    outline: 2px solid var(--focus-ring-color);
    outline-offset: 1px;
  }
  /* 視野はつかんで・ホイールで動かすので、スクロールバーは出さない（位置はスクリプトで動かす）。 */
  .MapCanvas {
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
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
  /* 名前と「…」を 1 段目に横に並べ、内訳の帯などはその下に全幅で置く。縦の flex
     だった頃は「…」が名前の下の段に回り、名前の下に「…」が出ていた。 */
  .RootNode {
    display: inline-grid;
    grid-template-columns: auto auto;
    place-items: center center;
    gap: 4px 2px;
    padding: 6px 14px;
    border: 2px solid var(--border-default);
    border-radius: 999px;
    background-color: var(--canvas-subtle);
    font-weight: 700;
  }
  .RootNode > :not(.NodeName, .RenameInput, .MenuButton, .Port) {
    grid-column: 1 / -1;
  }
  .RootNode > .Breakdown {
    justify-self: stretch;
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
    padding: 0 2px;
    color: var(--fg-muted);
    font-size: var(--font-label-sm);
    font-weight: 400;
    line-height: 1.4;
    white-space: nowrap;
  }
  /* 押せない印なので塗らない（塗るとボタンに見えた）。色の文字だけにして、
     色は文字に載せる *-text を使う（コントラストはテストで固定）。 */
  .Badge.Warn {
    color: var(--theme-color-Warning-text);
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
  /* 開く・畳むボタンは子が伸びる側に置く。左の枝は子が左へ伸びるので、名前の左に
     （右に置くと、押したあと子が反対側に現れて、どこが開いたのか追いにくかった）。 */
  .Node[data-side="left"] > .Toggle {
    order: -1;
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
