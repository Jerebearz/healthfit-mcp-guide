import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
export const id = z.string().regex(/^[0-9a-f]{64}$/);
const pagination = {
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(100).default(25),
};
const dates = {
  from: z.iso.date().optional(),
  through: z.iso.date().optional(),
  sport: z.string().max(80).optional(),
};
const single = { id, ...pagination, includeGps: z.boolean().default(false) };
const tools = {
  get_sync_status: [
    "Last scan UTC, completed full scan, failed file and indexed workout counts",
    {},
  ],
  get_workouts: [
    "Newest first. UTC dates inclusive. Exact FIT sport or subtype. Meters, timer seconds and average bpm are recorded. best_km is derived elapsed seconds.",
    { ...dates, ...pagination },
  ],
  get_training_load: [
    "Recorded volume by sport, with coverage counts. No inferred physiological load.",
    dates,
  ],
  get_personal_records: [
    "Longest distance, longest timer and fastest observed complete km by sport. Returns workout IDs.",
    dates,
  ],
  compare_workouts: [
    "Recorded summaries and derived metrics for 2–10 IDs.",
    { ids: z.array(id).min(2).max(10) },
  ],
  get_workout_details: [
    "Select a FIT message group. First response lists available groups. Laps include calculated interval performance. GPS only with explicit user request.",
    { ...single, group: z.string().default("sessionMesgs") },
  ],
  get_workout_splits: [
    "Observed km crossings using elapsed time including pauses. No interpolation. Empty if unavailable or under 1 km.",
    { id, ...pagination },
  ],
  get_workout_streams: [
    "Recorded FIT samples. Select camelCase metrics e.g. heartRate, power, distance. every selects every nth record within this source page. GPS only with explicit user request.",
    {
      ...single,
      metrics: z.array(z.string()).max(40).optional(),
      every: z.number().int().positive().max(100).default(1),
    },
  ],
};
const columns = "id,started,sport,subtype,meters,seconds,hr,best_km,zones";
const summary = (r) => ({ ...r, zones: JSON.parse(r.zones) });
export function sanitize(data, gps) {
  return JSON.parse(
    JSON.stringify(data, (k, v) =>
      !gps &&
      (/position|latitude|longitude|coord|gps|location|developerFields/i.test(
        k,
      ) ||
        /(^|_)(lat|lon|long)$/i.test(k) ||
        /(Lat|Lon|Long)$/.test(k))
        ? undefined
        : v,
    ),
  );
}
export async function query(db, name, a) {
  const stmt = (sql, ...v) => db.prepare(sql).bind(...v);
  const all = async (...args) => (await stmt(...args).all()).results;
  const { offset: o, limit: l } = a;
  if (name === "get_sync_status")
    return stmt(
      "SELECT (SELECT count(*) FROM workouts) workouts,(SELECT count(*) FROM sources WHERE failed=1) failedFiles,s.* FROM (SELECT 1) LEFT JOIN sync s ON 1",
    ).first();
  if (name === "compare_workouts") {
    const rows = await all(
      "SELECT " +
        columns +
        " FROM workouts WHERE id IN (" +
        a.ids.map(() => "?").join() +
        ")",
      ...a.ids,
    );
    return a.ids.map((id) => {
      const r = rows.find((x) => x.id === id);
      return r ? summary(r) : { id, unavailable: true };
    });
  }
  if (!a.id) {
    const where =
      " FROM workouts WHERE started>=? AND started<=?" +
      (a.sport ? " AND (sport=? OR subtype=?)" : "");
    const values = [
      a.from ?? "",
      (a.through ?? "9999-12-31") + "T23:59:59.999Z",
      ...(a.sport ? [a.sport, a.sport] : []),
    ];
    if (name === "get_training_load")
      return all(
        "SELECT sport,count(*) workouts,sum(seconds) timerSeconds,count(seconds) withTime,sum(meters) meters,count(meters) withDistance" +
          where +
          " GROUP BY sport",
        ...values,
      );
    if (name === "get_personal_records") {
      const result = {};
      for (const [key, fn] of [
        ["meters", "max"],
        ["seconds", "max"],
        ["best_km", "min"],
      ])
        result[key] = await all(
          "SELECT sport,id," +
            fn +
            "(" +
            key +
            ") value" +
            where +
            " AND " +
            key +
            " IS NOT NULL GROUP BY sport",
          ...values,
        );
      return result;
    }
    const rows = await all(
      "SELECT " +
        columns +
        where +
        " ORDER BY started DESC,id LIMIT ? OFFSET ?",
      ...values,
      l + 1,
      o,
    );
    return {
      items: rows.slice(0, l).map(summary),
      nextOffset: rows.length > l ? o + l : null,
    };
  }
  const w = await stmt("SELECT * FROM workouts WHERE id=?", a.id).first();
  if (!w) return { unavailable: true };
  const kind = a.group ?? (a.every ? "recordMesgs" : "splits");
  const available = (
    await all("SELECT DISTINCT kind FROM pages WHERE revision=?", w.revision)
  ).map((x) => x.kind);
  const pages = await all(
    "SELECT body FROM pages WHERE revision=? AND kind=? AND n BETWEEN ? AND ? ORDER BY n",
    w.revision,
    kind,
    o - (o % 100),
    o + l,
  );
  const data = pages.flatMap((x) => JSON.parse(x.body)).slice(o % 100);
  const items = data.slice(0, l).flatMap((raw, i) => {
    if ((o + i) % (a.every ?? 1)) return [];
    const r = sanitize(raw, a.includeGps);
    const recorded = a.metrics
      ? Object.fromEntries(
          ["timestamp", ...a.metrics].map((k) => [
            k,
            Object.hasOwn(r, k) ? r[k] : null,
          ]),
        )
      : r;
    const speed = r.enhancedSpeed ?? r.speed;
    const calculated =
      kind === "lapMesgs"
        ? {
            secondsPerKm:
              r.totalDistance > 0 && r.totalTimerTime != null
                ? (1000 * r.totalTimerTime) / r.totalDistance
                : null,
          }
        : kind === "recordMesgs"
          ? { secondsPerKm: speed > 0 ? 1000 / speed : null }
          : undefined;
    return [kind === "splits" ? r : { recorded, calculated }];
  });
  const { revision, ...rest } = w;
  return {
    summary: summary(rest),
    available,
    kind,
    items,
    nextOffset: data.length > l ? o + l : null,
    unavailable: !available.includes(kind),
  };
}
export function server(db) {
  const m = new McpServer({ name: "healthfit", version: "1.0.0" });
  for (const [name, [description, inputSchema]] of Object.entries(tools))
    m.registerTool(
      name,
      {
        description,
        inputSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: false,
        },
      },
      async (a) => {
        try {
          return {
            content: [
              { type: "text", text: JSON.stringify(await query(db, name, a)) },
            ],
          };
        } catch {
          return {
            isError: true,
            content: [{ type: "text", text: "Query unavailable" }],
          };
        }
      },
    );
  return m;
}
