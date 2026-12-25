/** ファイルをまとめて読むときに、同時に開く数。 */
const READ_CONCURRENCY = 16;

/** 同時に `limit` 個まで走らせて、全部の結果を待つ。 */
async function mapLimit(items, limit, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

module.exports = { READ_CONCURRENCY, mapLimit };
