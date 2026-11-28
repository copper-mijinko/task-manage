/**
 * ツリーの列の幅を、ペインの幅に合わせて決める。
 *
 * 名前の列（先頭）が残りの幅を受け持つ。ペインが狭くなったら、まず名前の列が
 * 縮むが、名前が読みにくい幅（`comfortName`）を割りそうになったら、ほかの列が
 * 自分の最小幅まで、余った幅を出す（日付の列などは空欄が多いのに幅を保ち、名前だけが
 * 切れていた）。ほかの列の「望む幅」は覚えたままなので、広がれば元に戻る。
 * すべての列が最小幅になっても足りなければ、名前も最小幅で止め、横にスクロールする。
 */
export interface FitInput {
  /** 列に配れる幅（チェック欄などを除く）。 */
  available: number;
  /** 各列の望む幅（利用者が決めた幅か既定の幅）。先頭は名前の列。 */
  preferred: number[];
  /** 各列の最小幅。 */
  mins: number[];
}

/** 名前の列が、ほかの列に幅を出させてでも確保したい幅。 */
export function comfortNameWidth(available: number, nameMin: number): number {
  return Math.max(nameMin, Math.min(available * 0.4, nameMin * 1.6));
}

export function fitColumnWidths({ available, preferred, mins }: FitInput): number[] {
  if (preferred.length === 0) return [];
  const nameMin = mins[0] ?? 0;
  let others = preferred.slice(1).map((width, index) => Math.max(mins[index + 1] ?? 0, width));
  const sum = (list: number[]) => list.reduce((total, width) => total + width, 0);
  let name = available - sum(others);
  const comfort = comfortNameWidth(available, nameMin);
  if (name < comfort) {
    const slack = others.map((width, index) => Math.max(0, width - (mins[index + 1] ?? 0)));
    const totalSlack = sum(slack);
    const take = Math.min(comfort - name, totalSlack);
    if (take > 0) others = others.map((width, index) => width - (slack[index] / totalSlack) * take);
    name = available - sum(others);
  }
  return [Math.max(nameMin, name), ...others];
}
