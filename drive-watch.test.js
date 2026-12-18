import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { decodeJwt } from "jose";
import { handleDriveNotification, renewDriveWatch } from "./drive-watch.js";
import { hash, sourceVersion } from "./sources.js";

test("Drive notifications filter uploads, retry failed dispatches, and renew the watch", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(readFileSync("schema.sql", "utf8"));
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const env = {
    ORIGIN: "https://healthfit.example.com",
    FOLDER: "healthfit-folder",
    REPO: "owner/healthfit",
    GOOGLE_SA: JSON.stringify({
      client_email: "test@example.com",
      private_key: privateKey,
    }),
    GITHUB_DISPATCH_TOKEN: "test-dispatch-token\n",
    ZONES: "[]",
    DB: {
      prepare: (sql) => {
        const bind = (...params) => ({
          first: (column) => {
            const row = db.prepare(sql).get(...params);
            return column ? (row?.[column] ?? null) : (row ?? null);
          },
          all: () => ({ results: db.prepare(sql).all(...params) }),
          run: () => db.prepare(sql).run(...params),
        });
        return { ...bind(), bind };
      },
    },
  };
  const file = {
    id: "file-one",
    name: "run.FIT",
    parents: [env.FOLDER],
    modifiedTime: "2026-12-12T00:00:00Z",
    md5Checksum: "abc",
  };
  db.prepare("INSERT INTO sources VALUES(?,?,NULL,0)").run(
    hash(file.id),
    sourceVersion(file, []),
  );

  const cursor = () =>
    db.prepare("SELECT page_token FROM drive_watch_cursor").get().page_token;
  let channel,
    watches = 0,
    dispatches = 0,
    githubStatus = 503,
    includeNewFile = false;
  const notify = (state, headers = {}) =>
    handleDriveNotification(
      new Request(env.ORIGIN + "/drive-notifications", {
        method: "POST",
        headers: {
          "X-Goog-Channel-ID": channel.id,
          "X-Goog-Channel-Token": channel.token,
          "X-Goog-Resource-ID": "resource-" + watches,
          "X-Goog-Resource-State": state,
          ...headers,
        },
      }),
      env,
    );
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.host === "oauth2.googleapis.com") {
      assert.equal(
        decodeJwt(options.body.get("assertion")).scope,
        "https://www.googleapis.com/auth/drive.readonly",
      );
      return Response.json({ access_token: "test-google-token" });
    }
    if (url.host === "api.github.com") {
      assert.equal(
        url.pathname,
        "/repos/owner/healthfit/actions/workflows/sync.yml/dispatches",
      );
      assert.equal(
        options.headers.Authorization,
        "Bearer test-dispatch-token",
      );
      assert.deepEqual(JSON.parse(options.body), { ref: "main" });
      dispatches++;
      return new Response(null, { status: githubStatus });
    }
    assert.equal(url.host, "www.googleapis.com");
    if (url.pathname.endsWith("/startPageToken"))
      return Response.json({ startPageToken: "start" });
    if (url.pathname.endsWith("/watch")) {
      watches++;
      channel = JSON.parse(options.body);
      assert.equal(channel.address, env.ORIGIN + "/drive-notifications");
      assert.equal(url.searchParams.get("pageToken"), cursor());
      assert.equal((await notify("sync")).status, 204);
      return Response.json({
        id: channel.id,
        resourceId: "resource-" + watches,
        expiration: channel.expiration,
      });
    }
    assert.equal(url.pathname, "/drive/v3/changes");
    switch (url.searchParams.get("pageToken")) {
      case "start":
        return Response.json({
          changes: [
            { file },
            { file: { ...file, id: "other-folder", parents: ["outside"] } },
            { file: { ...file, id: "other-type", name: "notes.txt" } },
          ],
          newStartPageToken: "filtered",
        });
      case "filtered":
        return Response.json(
          includeNewFile
            ? { changes: [], nextPageToken: "next" }
            : { changes: [], newStartPageToken: "filtered" },
        );
      case "next":
        return Response.json({
          changes: [{ file: { ...file, id: "new-file" } }],
          newStartPageToken: "end",
        });
      case "end":
        return Response.json({ changes: [], newStartPageToken: "end" });
      default:
        throw Error("Unexpected cursor");
    }
  });

  assert.deepEqual(
    await renewDriveWatch({ ...env, GITHUB_DISPATCH_TOKEN: "" }),
    { active: false },
  );
  assert.deepEqual(await renewDriveWatch(env), { active: true });
  assert.equal(
    db.prepare("SELECT confirmed FROM drive_watch_channels").get().confirmed,
    1,
  );
  assert.equal(
    (await notify("change", { "X-Goog-Channel-Token": "a".repeat(64) })).status,
    403,
  );
  assert.equal(
    (await notify("change", { "X-Goog-Resource-ID": "other" })).status,
    403,
  );
  assert.equal((await notify("change")).status, 204);
  assert.equal(cursor(), "filtered");
  assert.equal(dispatches, 0);

  includeNewFile = true;
  assert.equal((await notify("change")).status, 503);
  assert.equal(cursor(), "filtered");
  githubStatus = 204;
  assert.equal((await notify("change")).status, 204);
  assert.equal(cursor(), "end");
  assert.equal((await notify("change")).status, 204);
  assert.equal(dispatches, 2);

  assert.deepEqual(await renewDriveWatch(env), { active: true });
  assert.equal(watches, 1);
  db.prepare("UPDATE drive_watch_channels SET expires_at=?").run(
    Date.now() + 60_000,
  );
  assert.deepEqual(await renewDriveWatch(env), { active: true });
  assert.equal(watches, 2);
  assert.equal(cursor(), "end");
});
