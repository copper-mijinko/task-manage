/** 一覧に並ぶ行のうち、道を引くのに要る部分。 */
export interface PathGuideRow {
  path: string;
  depth: number;
}

/** 行ごとの道: 縦線を上から下まで濃くする段と、自分への横枝まで濃くするか。 */
export interface PathGuides {
  /** 行の経路 → 縦線を通しで濃くする段（昇順）。 */
  through: Map<string, number[]>;
  /** 道がこの行へ降りてくる（自分の親の段で縦線を中央で止め、横枝まで濃くする）。 */
  ends: Set<string>;
}

/**
 * 選んだ行（いくつでも）への道を、行ごとの濃くする線に直す。
 *
 * 祖先の行の次の行から、道の次の行の手前までは、その祖先の段の縦線を通しで濃くする。
 * 道の次の行では、縦線を中央で止めて自分への横枝まで濃くする（「└」の形）。
 * 道が何本あっても、同じ線は一度だけ数える。同じ行で「通し」と「└」が重なれば、
 * 下の道へ線が続くので両方を描く。
 */
export function buildPathGuides(
  rows: readonly PathGuideRow[],
  targets: Iterable<string>
): PathGuides {
  const through = new Map<string, Set<number>>();
  const ends = new Set<string>();
  const index = new Map(rows.map((row, i) => [row.path, i]));
  const seen = new Set<string>();
  for (const target of targets) {
    if (!index.has(target)) continue;
    const parts = target.split("/");
    for (let length = 1; length < parts.length; length += 1) {
      const child = parts.slice(0, length + 1).join("/");
      // 同じ枝はもう引いてある（兄弟を複数選んだときの共通の祖先など）。
      if (seen.has(child)) continue;
      seen.add(child);
      const from = index.get(parts.slice(0, length).join("/"));
      const to = index.get(child);
      if (from === undefined || to === undefined) continue;
      const level = rows[from].depth;
      for (let i = from + 1; i < to; i += 1) {
        const path = rows[i].path;
        let levels = through.get(path);
        if (!levels) through.set(path, (levels = new Set()));
        levels.add(level);
      }
      ends.add(rows[to].path);
    }
  }
  return {
    through: new Map(
      [...through].map(([path, levels]) => [path, [...levels].sort((a, b) => a - b)])
    ),
    ends,
  };
}
