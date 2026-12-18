import { readFileSync } from "node:fs";
import { decode } from "./fit.js";
if (process.argv.length < 3)
  throw Error("Supply a local FIT path outside the repository");
for (const path of process.argv.slice(2)) {
  try {
    const { pages } = decode(readFileSync(path), []);
    const schema = {};
    for (const [, kind, , body] of pages) {
      const group = (schema[kind] ??= { count: 0, fields: new Set() });
      const items = JSON.parse(body);
      group.count += items.length;
      for (const item of items)
        for (const k of Object.keys(item)) group.fields.add(k);
    }
    for (const [kind, g] of Object.entries(schema))
      console.log(kind, g.count, [...g.fields].join(", "));
  } catch {
    console.error("Unsupported or damaged FIT");
    process.exitCode = 1;
  }
}
