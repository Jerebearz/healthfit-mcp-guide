import { createHash } from "node:crypto";

export const hash = (value) => createHash("sha256").update(value).digest("hex");

export const sourceVersion = (file, edges) =>
  hash(file.md5Checksum + file.modifiedTime + JSON.stringify(edges) + "v1");

export async function knownSources(db, ids) {
  if (!ids.length) return {};
  const { results } = await db
    .prepare(
      "SELECT source,version FROM sources WHERE failed=0 AND source IN (" +
        ids.map(() => "?").join() +
        ")",
    )
    .bind(...ids)
    .all();
  return Object.fromEntries(
    results.map(({ source, version }) => [source, version]),
  );
}
