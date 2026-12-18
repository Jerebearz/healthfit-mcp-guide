// Local dummy credentials only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
const base = "http://localhost:8876",
  redirect_uri = "https://example.org/cb",
  resource = base + "/mcp";
const post = (path, body, headers = {}) =>
  fetch(base + path, {
    method: "POST",
    redirect: "manual",
    headers: { origin: base, ...headers },
    body,
  });
assert.equal((await fetch(resource)).status, 401);
assert.equal(
  (await fetch(base + "/.well-known/oauth-protected-resource/mcp")).status,
  200,
);
const { client_id } = await (
  await post(
    "/register",
    JSON.stringify({
      redirect_uris: [redirect_uri],
      client_name: "Local",
      token_endpoint_auth_method: "none",
    }),
    { "content-type": "application/json" },
  )
).json();
assert.ok(client_id);
const code_verifier = "a".repeat(64);
const path =
  "/authorize?" +
  new URLSearchParams({
    client_id,
    redirect_uri,
    response_type: "code",
    resource,
    scope: "read",
    state: "test",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256")
      .update(code_verifier)
      .digest("base64url"),
  });
const consent = await fetch(base + path);
assert.equal(consent.status, 200);
assert.equal(consent.headers.get("referrer-policy"), "strict-origin");
assert.equal(
  (
    await post(path, new URLSearchParams({ key: "x".repeat(40) }), {
      origin: "null",
    })
  ).status,
  403,
);
assert.equal(
  (await post(path, new URLSearchParams({ key: "wrong" }))).status,
  403,
);
const r = await post(path, new URLSearchParams({ key: "x".repeat(40) }));
assert.equal(r.status, 303);
const code = new URL(r.headers.get("location")).searchParams.get("code");
const token = await (
  await post(
    "/token",
    new URLSearchParams({
      client_id,
      code,
      redirect_uri,
      grant_type: "authorization_code",
      resource,
      code_verifier,
    }),
  )
).json();
assert.ok(token.access_token);
const res = await post(
  "/mcp",
  JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  {
    Authorization: "Bearer " + token.access_token,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  },
);
assert.equal(res.status, 200);
assert.equal((await res.json()).result.tools.length, 8);
console.log("Local OAuth and tool discovery OK");
