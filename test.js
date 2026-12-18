import test from "node:test";
import assert from "node:assert/strict";
import { Encoder, Profile } from "@garmin/fitsdk";
import { decode, analyze } from "./fit.js";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { server, query } from "./tools.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
const db = new DatabaseSync(":memory:");
db.exec(readFileSync("schema.sql", "utf8"));
const D = {
  prepare: (sql) => ({
    bind: (...v) => ({
      all: () => ({ results: db.prepare(sql).all(...v) }),
      first: () => db.prepare(sql).get(...v),
    }),
  }),
};
const t = new Date("2025-01-01T00:00:00Z");
function sample(sport) {
  const enc = new Encoder();
  const write = (type, data) => enc.onMesg(Profile.MesgNum[type], data);
  write("FILE_ID", {
    type: "activity",
    manufacturer: "development",
    timeCreated: t,
  });
  for (let i = 0; i <= 200; i++)
    write("RECORD", {
      timestamp: new Date(+t + i * 5000),
      distance: i * 10,
      heartRate: 130,
      positionLat: 12345,
      power: 120,
    });
  const s = {
    startTime: t,
    timestamp: new Date(+t + 1000000),
    sport,
    totalDistance: 2000,
    totalTimerTime: 1000,
  };
  write("LAP", s);
  write("SESSION", s);
  return enc.close();
}
test("Garmin roundtrip, idempotent D1 schema and all MCP calls", async () => {
  for (const sport of [
    "running",
    "cycling",
    "swimming",
    "training",
    "hiit",
    "running",
  ]) {
    const { row, pages } = decode(sample(sport), [120, 150]);
    assert.equal(row[8], 500);
    assert.equal(row[3], sport);
    assert.deepEqual(JSON.parse(row[9]).observedSeconds, [0, 1000, 0]);
    db.prepare(
      "insert or replace into workouts values(?,?,?,?,?,?,?,?,?,?)",
    ).run(...row);
    for (const p of pages)
      db.prepare("insert or replace into pages values(?,?,?,?)").run(...p);
  }
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: "test", version: "1" });
  await server(D).connect(a);
  await c.connect(b);
  const list = (await c.listTools()).tools;
  assert.equal(list.length, 8);
  const call = async (name, args = {}) => {
    const r = await c.callTool({ name, arguments: args });
    assert.ok(!r.isError, r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  const { items } = await call("get_workouts");
  assert.equal(items.length, 5);
  const id = items[0].id;
  for (const tool of list)
    await call(tool.name, { id, ids: [id, items[1].id] });
  const page = await call("get_workout_streams", { id, offset: 95, every: 5 });
  assert.equal(page.items.length, 5);
  assert.equal(page.nextOffset, 120);
  assert.ok(!JSON.stringify(page).includes("positionLat"));
  assert.equal(
    (await call("get_workout_streams", { id, includeGps: true })).items[0]
      .recorded.positionLat,
    12345,
  );
  assert.equal(
    (await call("get_workout_details", { id, group: "lapMesgs" })).items[0]
      .calculated.secondsPerKm,
    500,
  );
  assert.equal(
    (await call("get_workouts", { through: "2024-12-31" })).items.length,
    0,
  );
  await c.close();
});
test("invalid files and gaps", () => {
  assert.throws(() => decode(new Uint8Array(10), []));
  assert.equal(
    analyze(
      [{ timestamp: t, heartRate: 130 }, { timestamp: new Date(+t + 60000) }],
      t,
      [100],
    ).zones,
    null,
  );
});
import { run } from "./import.js";
import { dispatch } from "./bridge.js";
test("two-page backfill, interrupted import, retry and unchanged scan", async () => {
  const local = new DatabaseSync(":memory:");
  local.exec(readFileSync("schema.sql", "utf8"));
  const env = {
    ZONES: "[120,150]",
    DB: {
      exec: (s) => local.exec(s),
      prepare: (s) => ({
        bind: (...v) => ({ run: () => local.prepare(s).run(...v) }),
      }),
      batch: (xs) => xs.forEach((x) => x.run()),
    },
  };
  let broken = true,
    downloads = 0;
  async function mock(action, data) {
    if (action === "list")
      return {
        files: [
          {
            id: data.page ?? "running",
            modifiedTime: "2025",
            md5Checksum: "abc",
          },
        ],
        nextPageToken: data.page ? null : "cycling",
        known: Object.fromEntries(
          local
            .prepare("select * from sources where failed=0")
            .all()
            .map((r) => [r.source, r.version]),
        ),
      };
    if (action === "file") {
      downloads++;
      return sample(data.id);
    }
    if (action === "finish" && broken) {
      broken = false;
      throw Error();
    }
    return (await dispatch(env, action, data ?? {})).json();
  }
  const count = () => local.prepare("select count(*) n from workouts").get().n;
  await assert.rejects(run(mock));
  assert.equal(count(), 1);
  await run(mock);
  assert.equal(count(), 2);
  await run(mock);
  assert.equal(downloads, 3);
  assert.equal(local.prepare("select sum(failed) n from sources").get().n, 0);
});
import { serializeFit } from "./fit.js";
test("FIT uint64 fields retain precision without changing numeric measures", () => {
  assert.deepEqual(
    JSON.parse(serializeFit([{ bits: 18446744073709551615n, distance: 1.5 }])),
    [{ bits: "18446744073709551615", distance: 1.5 }],
  );
});
test("minor distance corrections preserve first crossings, resets invalidate them", () => {
  const records = [0, 1001, 999.99, 2001].map((distance, i) => ({
    timestamp: new Date(+t + i * 1000),
    distance,
  }));
  assert.equal(analyze(records, t, []).splits.length, 2);
  records[2].distance = 0;
  assert.equal(analyze(records, t, []).splits.length, 0);
});
