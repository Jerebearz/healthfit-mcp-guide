import { createRemoteJWKSet, jwtVerify } from "jose";
import { drive } from "./drive.js";
import { renewDriveWatch } from "./drive-watch.js";
import { hash, knownSources } from "./sources.js";
const issuer = "https://token.actions.githubusercontent.com";
const keys = createRemoteJWKSet(new URL(issuer + "/.well-known/jwks"));
export async function bridge(req, e, action) {
  const { payload: p } = await jwtVerify(
    (req.headers.get("Authorization") || "").replace(/^Bearer /, ""),
    keys,
    {
      issuer,
      audience: e.ORIGIN,
      algorithms: ["RS256"],
      requiredClaims: ["exp"],
    },
  );
  if (
    !e.REPO_ID ||
    p.repository_id !== e.REPO_ID ||
    p.repository_visibility !== "private" ||
    p.workflow_ref !== e.REPO + "/.github/workflows/sync.yml@refs/heads/main" ||
    !["schedule", "workflow_dispatch"].includes(p.event_name)
  )
    throw Error();
  try {
    return await dispatch(e, action, await req.json());
  } catch (err) {
    const error = /^Drive (API|OAuth) HTTP \d{3}$/.test(err?.message)
      ? err.message
      : err instanceof TypeError
        ? "Worker request type error"
        : "Worker sync operation failed";
    return Response.json({ error }, { status: 502 });
  }
}
export async function dispatch(e, action, dataIn) {
  const db = e.DB,
    stmt = (sql, ...args) => db.prepare(sql).bind(...args);
  const { page, id, modified, pages, source, version, row, failed, partial } =
    dataIn;
  switch (action) {
    case "watch":
      return Response.json(await renewDriveWatch(e));
    case "start":
      await db.exec(
        "INSERT INTO sync VALUES(1,datetime('now'),NULL,NULL) ON CONFLICT(singleton) DO UPDATE SET attempted=excluded.attempted,failed=NULL",
      );
      return Response.json({ edges: JSON.parse(e.ZONES) });
    case "list": {
      const params = new URLSearchParams({
        q: "'" + e.FOLDER + "' in parents and trashed=false",
        fields: "nextPageToken,files(id,name,modifiedTime,md5Checksum)",
        pageSize: "80",
        orderBy: "modifiedTime desc",
      });
      if (page) params.set("pageToken", page);
      const data = await (await drive(e, "/files?" + params)).json();
      const files = data.files.filter(
        (f) => /\.fit$/i.test(f.name) && f.md5Checksum,
      );
      return Response.json({
        files,
        nextPageToken: data.nextPageToken,
        known: await knownSources(
          db,
          files.map((file) => hash(file.id)),
        ),
      });
    }
    case "file": {
      if (!/^[\w-]+$/.test(id)) throw Error();
      const f = await (
        await drive(
          e,
          "/files/" + id + "?fields=parents,name,trashed,modifiedTime",
        )
      ).json();
      if (
        f.trashed ||
        !f.parents.includes(e.FOLDER) ||
        !/\.fit$/i.test(f.name) ||
        modified !== f.modifiedTime
      )
        throw Error();
      return new Response((await drive(e, "/files/" + id + "?alt=media")).body);
    }
    case "stage":
      await db.batch(
        pages.map((a) =>
          stmt("INSERT OR REPLACE INTO pages VALUES(?,?,?,?)", ...a),
        ),
      );
      break;
    case "finish":
      await db.batch([
        stmt(
          "DELETE FROM workouts WHERE id=(SELECT workout FROM sources WHERE source=?) AND id<>? AND NOT EXISTS (SELECT 1 FROM sources WHERE workout=workouts.id AND source<>?)",
          source,
          row[0],
          source,
        ),
        stmt(
          "INSERT OR REPLACE INTO workouts VALUES(?,?,?,?,?,?,?,?,?,?)",
          ...row,
        ),
        stmt(
          "INSERT OR REPLACE INTO sources VALUES(?,?,?,0)",
          source,
          version,
          row[0],
        ),
      ]);
      break;
    case "fail":
      await stmt(
        "INSERT INTO sources VALUES(?,?,NULL,1) ON CONFLICT(source) DO UPDATE SET failed=1,version=excluded.version",
        source,
        version,
      ).run();
      break;
    case "end":
      await stmt(
        "UPDATE sync SET failed=?,completed=CASE WHEN ? THEN completed ELSE datetime('now') END",
        +failed,
        +(failed || partial),
      ).run();
      break;
    default:
      throw Error();
  }
  return Response.json({});
}
