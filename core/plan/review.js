/**
 * 意味の確認（別の AI に確かめさせる）。
 *
 * 機械で照合できない「書き換えた本文で、意味が保たれているか」を、計画を書いたのとは別の AI に
 * 形を決めて答えさせ、その答えを機械で確かめる。
 *
 * 1. `packOf` — 書き換えた元ごとに、元の前の全文と行き先の後の全文を組にする（計画の意図や
 *    理由は入れない。書いた側の言い分に引きずられないため）。`digest` はその中身の指紋
 * 2. 確認する AI は、元の文を要点（1 文 1 事実）に分け、要点ごとに kept・changed・missing と、
 *    kept の根拠として後の本文からの引用を答える。統合で食い違う内容（conflicts）と、文脈が
 *    切れた言い回し（dangling）も挙げる
 * 3. `checkAnswer` — 答えの形・すべての元に答えたか・引用が本当に後の本文にあるかを確かめ、
 *    問題（changed・missing・conflicts・dangling）を返す。計画の `drop` に書いていない問題が
 *    あれば、計画は通らない（`core/plan/check.js`）
 */
const crypto = require("crypto");
const { squash } = require("./facts");

const STATUSES = new Set(["kept", "changed", "missing"]);

/**
 * @typedef {{ from: string, name: string, before: string, after: { id: string, name: string, body: string }[] }} ReviewItem
 */

/**
 * @param {ReviewItem[]} items
 */
function digestOf(items) {
  return crypto.createHash("sha256").update(JSON.stringify(items)).digest("hex").slice(0, 16);
}

const ANSWER_SHAPE = `{
  "by": "<あなたの名前（モデル名など）>",
  "answers": [
    {
      "from": "<元の id>",
      "points": [
        { "text": "<元の文の要点（1 文 1 事実）>", "status": "kept", "quote": "<後の本文からそのまま写した根拠>" },
        { "text": "<要点>", "status": "changed", "quote": "<変わった後の文（あれば）>", "note": "<どう変わったか>" },
        { "text": "<要点>", "status": "missing", "note": "<どこにも無い>" }
      ],
      "conflicts": [ { "text": "<食い違う内容>", "note": "<どちらが残ったか>" } ],
      "dangling": [ { "text": "<指す先が分からなくなった言い回し>", "note": "<何を指していたか>" } ]
    }
  ]
}`;

/**
 * 確認する AI への手順。これだけを読めば答えられるように書く（tm を知らなくてよい）。
 * @param {number} count
 */
function instructionsFor(count) {
  return [
    "あなたは、ノートの整理で情報が落ちていないかを確かめる係です。整理した本人ではありません。",
    `下の items に、書き換えたノートが ${count} 件あります。各 item の before は整理の前の文、after は整理の後に、その情報が入っているはずのノートの文（複数あり得る）です。`,
    "手順:",
    "1. before を、要点（1 文 1 事実。誰が・何を・いつ・どうする・しない・決めた・未定など）に分ける。細かすぎず、意味の単位で。見出しや飾りの言葉は要点にしない。",
    "2. 要点ごとに、after のどこかに同じ意味で残っているかを判断する。",
    "   - kept: 同じ意味で残っている。quote に、after の文からそのまま（1 字も変えずに）写した根拠を入れる。言い換えでもよいが、意味が同じであること。",
    "   - changed: 残っているが意味が変わった（否定・数量・主語・確度・条件の違いなど）。note に何がどう変わったかを書く。",
    "   - missing: after のどこにも無い。",
    "3. 複数のノートを 1 つにまとめた（after に別の元の内容もある）なら、互いに食い違う内容（期限・方針・結論など）を conflicts に挙げ、after でどちらが残ったかを note に書く。",
    "4. 「上記」「この件」「前述の方針」のように、after では何を指すか分からなくなった言い回しを dangling に挙げる。",
    "5. 迷ったら kept にしない（changed か missing にして note に理由）。quote は機械が after の文と照合するので、写し間違えると誤りになる。",
    "答えは、下の形の JSON だけを返す（説明の文は付けない）。すべての item に answers を 1 つずつ。",
    ANSWER_SHAPE,
  ].join("\n");
}

/**
 * @param {ReviewItem[]} items
 */
function packOf(items) {
  return { digest: digestOf(items), instructions: instructionsFor(items.length), items };
}

/** 引用の照合のための形（空白・全角半角の違いと、Markdown の強調の記号を除く）。 */
const plain = (text) => squash(String(text ?? "").replace(/[*_~]+/g, ""));

/**
 * 確認の答えを確かめる。
 *
 * @param {any} review 計画の `review`（`{ by, digest, answers }`）
 * @param {ReviewItem[]} items いまの計画で確認が要る元
 * @returns {{ errors: { code: string, from?: string, message: string }[],
 *   issues: { from: string, type: "changed" | "missing" | "conflict" | "dangling", text: string, note?: string }[],
 *   points: number }}
 */
function checkAnswer(review, items) {
  /** @type {{ code: string, from?: string, message: string }[]} */
  const errors = [];
  /** @type {{ from: string, type: "changed" | "missing" | "conflict" | "dangling", text: string, note?: string }[]} */
  const issues = [];
  let points = 0;
  const answers = Array.isArray(review?.answers) ? review.answers : null;
  if (!answers) {
    errors.push({ code: "REVIEW_INVALID", message: "review.answers がありません（配列）" });
    return { errors, issues, points };
  }
  const byFrom = new Map();
  for (const answer of answers) {
    if (!answer || typeof answer.from !== "string") {
      errors.push({
        code: "REVIEW_INVALID",
        message: "answers の各項目に from（元の id）が要ります",
      });
      continue;
    }
    byFrom.set(answer.from, answer);
  }
  for (const item of items) {
    const answer = byFrom.get(item.from);
    if (!answer) {
      errors.push({
        code: "REVIEW_INVALID",
        from: item.from,
        message: `「${item.name}」（${item.from}）への答えがありません`,
      });
      continue;
    }
    const list = Array.isArray(answer.points) ? answer.points : [];
    if (list.length === 0)
      errors.push({
        code: "REVIEW_INVALID",
        from: item.from,
        message: `「${item.name}」の points が空です（元の文を要点に分けて答える）`,
      });
    const after = plain(item.after.map((entry) => `${entry.name}\n${entry.body}`).join("\n"));
    for (const point of list) {
      points += 1;
      const text = String(point?.text ?? "").trim();
      if (!text || !STATUSES.has(point?.status)) {
        errors.push({
          code: "REVIEW_INVALID",
          from: item.from,
          message: `「${item.name}」の要点の形が違います（text と、status は kept・changed・missing）`,
        });
        continue;
      }
      if (point.status === "kept") {
        const quote = plain(point.quote);
        if (!quote || !after.includes(quote))
          errors.push({
            code: "REVIEW_QUOTE",
            from: item.from,
            message: `「${item.name}」の要点「${text.slice(0, 60)}」の引用が、後の本文にありません（${quote ? `「${String(point.quote).slice(0, 60)}」` : "quote が空"}）`,
          });
      } else
        issues.push({
          from: item.from,
          type: point.status,
          text,
          ...(point.note ? { note: String(point.note) } : {}),
        });
    }
    for (const [key, type] of [
      ["conflicts", "conflict"],
      ["dangling", "dangling"],
    ])
      for (const entry of Array.isArray(answer[key]) ? answer[key] : []) {
        const text = String(entry?.text ?? "").trim();
        if (text)
          issues.push({
            from: item.from,
            type: /** @type {"conflict" | "dangling"} */ (type),
            text,
            ...(entry.note ? { note: String(entry.note) } : {}),
          });
      }
  }
  return { errors, issues, points };
}

module.exports = { packOf, digestOf, checkAnswer, instructionsFor };
