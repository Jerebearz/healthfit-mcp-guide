import { decode } from "./fit.js";
import { hash, sourceVersion } from "./sources.js";
const origin = process.env.ORIGIN;
let token,
  expires = 0;
async function call(action, data = {}) {
  if (Date.now() > expires) {
    const u = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
    u.searchParams.set("audience", origin);
    token = (
      await (
        await fetch(u, {
          headers: {
            Authorization:
              "Bearer " + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
          },
        })
      ).json()
    ).value;
    expires = Date.now() + 180000;
  }
  const r = await fetch(origin + "/internal/" + action, {
    method: "POST",
    redirect: "error",
    headers: { Authorization: "Bearer " + token },
    body: JSON.stringify(data),
  });
  if (!r.ok) {
    const detail = await r.json().catch(() => ({}));
    const reason = detail.error ? " " + detail.error + "." : "";
    throw Error(action + " returned HTTP " + r.status + "." + reason);
  }
  return action === "file" ? new Uint8Array(await r.arrayBuffer()) : r.json();
}
export async function run(call) {
  const { edges } = await call("start");
  let page,
    failed = false,
    count = 0;
  do {
    const res = await call("list", { page });
    for (const f of res.files) {
      const source = hash(f.id),
        version = sourceVersion(f, edges);
      if (res.known[source] === version || count >= 100) continue;
      try {
        const data = await call("file", { id: f.id, modified: f.modifiedTime });
        const { row, pages } = decode(data, edges);
        for (let i = 0; i < pages.length; i += 30)
          await call("stage", { pages: pages.slice(i, i + 30) });
        await call("finish", { source, version, row });
        count++;
      } catch {
        failed = true;
        await call("fail", { source, version });
      }
    }
    page = res.nextPageToken;
  } while (page && count < 100);
  await call("end", { failed, partial: count >= 100 });
  if (failed) throw Error();
}
if (process.env.GITHUB_ACTIONS && process.argv[1]?.endsWith("/import.js")) {
  try {
    const watch = await call("watch");
    if (watch.active) console.log("Drive notifications active.");
  } catch (error) {
    console.error("Drive notification setup or renewal failed.", error.message);
    process.exitCode = 1;
  }
  await run(call).catch((error) => {
    console.error("Sync incomplete. Inspect get_sync_status.", error.message);
    process.exitCode = 1;
  });
}
