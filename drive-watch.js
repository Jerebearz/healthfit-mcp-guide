import { randomBytes, timingSafeEqual } from "node:crypto";
import { drive } from "./drive.js";
import { hash, knownSources, sourceVersion } from "./sources.js";

const day = 24 * 60 * 60 * 1000;
export const driveWebhookPath = "/drive-notifications";

export async function renewDriveWatch(e) {
  if (!e.GITHUB_DISPATCH_TOKEN) return { active: false };
  const now = Date.now();
  const active = await e.DB.prepare(
    "SELECT id FROM drive_watch_channels WHERE resource_id IS NOT NULL AND expires_at>? LIMIT 1",
  )
    .bind(now + 2 * day)
    .first();
  if (active) return { active: true };

  let cursor = await e.DB.prepare(
    "SELECT page_token FROM drive_watch_cursor WHERE singleton=1",
  ).first("page_token");
  if (!cursor) {
    const { startPageToken } = await (
      await drive(e, "/changes/startPageToken")
    ).json();
    if (!startPageToken) throw Error("Drive changes cursor missing");
    await e.DB.prepare("INSERT OR IGNORE INTO drive_watch_cursor VALUES(1,?)")
      .bind(startPageToken)
      .run();
    cursor = await e.DB.prepare(
      "SELECT page_token FROM drive_watch_cursor WHERE singleton=1",
    ).first("page_token");
  }

  const id = crypto.randomUUID();
  const token = randomBytes(32).toString("hex");
  const expiration = now + 7 * day - 60_000;
  await e.DB.prepare("DELETE FROM drive_watch_channels WHERE expires_at<=?")
    .bind(now)
    .run();
  // Drive can send its initial notification before returning the watch response.
  await e.DB.prepare(
    "INSERT INTO drive_watch_channels(id,token_hash,expires_at) VALUES(?,?,?)",
  )
    .bind(id, hash(token), expiration)
    .run();
  const watch = await (
    await drive(
      e,
      "/changes/watch?" + new URLSearchParams({ pageToken: cursor }),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          type: "web_hook",
          address: e.ORIGIN + driveWebhookPath,
          token,
          expiration: String(expiration),
        }),
      },
    )
  ).json();
  const expiresAt = Number(watch.expiration);
  if (
    watch.id !== id ||
    !watch.resourceId ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= now
  )
    throw Error("Drive watch response incomplete");
  await e.DB.prepare(
    "UPDATE drive_watch_channels SET resource_id=?,expires_at=? WHERE id=?",
  )
    .bind(watch.resourceId, expiresAt, id)
    .run();
  return { active: true };
}

async function includesUnimportedFile(e, changes, edges) {
  const candidates = changes.flatMap(({ removed, file }) =>
    !removed &&
    file?.id &&
    !file.trashed &&
    file.parents?.includes(e.FOLDER) &&
    /\.fit$/i.test(file.name) &&
    file.md5Checksum &&
    file.modifiedTime
      ? [{ source: hash(file.id), version: sourceVersion(file, edges) }]
      : [],
  );
  const known = await knownSources(
    e.DB,
    candidates.map(({ source }) => source),
  );
  return candidates.some(({ source, version }) => known[source] !== version);
}

async function dispatchImport(e) {
  const result = await fetch(
    "https://api.github.com/repos/" +
      e.REPO +
      "/actions/workflows/sync.yml/dispatches",
    {
      method: "POST",
      redirect: "manual",
      headers: {
        Authorization: "Bearer " + e.GITHUB_DISPATCH_TOKEN.trim(),
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2026-03-10",
        "User-Agent": "HealthFit MCP",
      },
      body: JSON.stringify({ ref: "main" }),
    },
  );
  if (!result.ok) throw Error("GitHub dispatch HTTP " + result.status);
}

export async function handleDriveNotification(req, e) {
  const id = req.headers.get("X-Goog-Channel-ID");
  const token = req.headers.get("X-Goog-Channel-Token");
  const resource = req.headers.get("X-Goog-Resource-ID");
  const state = req.headers.get("X-Goog-Resource-State");
  if (
    req.method !== "POST" ||
    !e.GITHUB_DISPATCH_TOKEN ||
    id?.length !== 36 ||
    !/^[a-f0-9]{64}$/.test(token ?? "") ||
    !resource
  )
    return new Response(null, { status: 403 });

  let phase = "channel";
  try {
    const channel = await e.DB.prepare(
      "SELECT token_hash,resource_id FROM drive_watch_channels WHERE id=? AND expires_at>?",
    )
      .bind(id, Date.now())
      .first();
    if (
      !channel ||
      (channel.resource_id && channel.resource_id !== resource) ||
      !timingSafeEqual(
        Buffer.from(channel.token_hash, "hex"),
        Buffer.from(hash(token), "hex"),
      )
    )
      return new Response(null, { status: 403 });

    if (state === "sync") {
      await e.DB.prepare(
        "UPDATE drive_watch_channels SET confirmed=1 WHERE id=?",
      )
        .bind(id)
        .run();
      return new Response(null, { status: 204 });
    }
    if (state !== "change") return new Response(null, { status: 204 });
    if (!channel.resource_id) return new Response(null, { status: 503 });

    phase = "changes";
    const previous = await e.DB.prepare(
      "SELECT page_token FROM drive_watch_cursor WHERE singleton=1",
    ).first("page_token");
    if (!previous) throw Error("Drive changes cursor missing");
    const edges = JSON.parse(e.ZONES);
    const params = new URLSearchParams({
      includeRemoved: "false",
      pageSize: "50",
      fields:
        "nextPageToken,newStartPageToken,changes(removed,file(id,name,parents,trashed,modifiedTime,md5Checksum))",
    });
    let cursor = previous,
      hasNewFile = false,
      more = true;
    // A large backlog can go straight to the existing full scan.
    for (let page = 0; more && page < 5; page++) {
      params.set("pageToken", cursor);
      const changes = await (await drive(e, "/changes?" + params)).json();
      cursor = changes.nextPageToken ?? changes.newStartPageToken;
      if (!cursor || !Array.isArray(changes.changes))
        throw Error("Drive changes response incomplete");
      more = Boolean(changes.nextPageToken);
      hasNewFile ||= await includesUnimportedFile(e, changes.changes, edges);
    }
    if (hasNewFile || more) {
      phase = "dispatch";
      await dispatchImport(e);
    }
    phase = "checkpoint";
    if (cursor !== previous) {
      // Checkpoint after dispatch and avoid overwriting a concurrent checkpoint.
      await e.DB.prepare(
        "UPDATE drive_watch_cursor SET page_token=? WHERE singleton=1 AND page_token=?",
      )
        .bind(cursor, previous)
        .run();
    }
    return new Response(null, { status: 204 });
  } catch (err) {
    const message = err?.message ?? "";
    const reason =
      /^(Drive (API|OAuth) HTTP \d{3}|GitHub dispatch HTTP \d{3}|Drive changes (cursor missing|response incomplete))$/.test(
        message,
      )
        ? message
        : err instanceof TypeError
          ? "Worker request type error"
          : "Worker operation failed";
    console.error("Drive notification failed", { phase, reason });
    return new Response(null, { status: 503 });
  }
}
