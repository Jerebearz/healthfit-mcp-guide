import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { WebStandardStreamableHTTPServerTransport as Transport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { server } from "./tools.js";
import { bridge } from "./bridge.js";
import { driveWebhookPath, handleDriveNotification } from "./drive-watch.js";
const deny = () => new Response("Denied", { status: 403 });
const apiHandler = {
  async fetch(req, e) {
    if (new URL(req.url).pathname != "/mcp" || req.method !== "POST")
      return new Response(null, { status: 405 });
    const transport = new Transport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server(e.DB).connect(transport);
    return transport.handleRequest(req);
  },
};
const defaultHandler = {
  async fetch(req, e) {
    if (new URL(req.url).pathname != "/authorize") return deny();
    const auth = await e.OAUTH_PROVIDER.parseAuthRequest(req);
    if (
      !auth.codeChallenge ||
      auth.codeChallengeMethod !== "S256" ||
      !JSON.parse(e.CALLBACKS).includes(auth.redirectUri)
    )
      return deny();
    if (req.method === "GET")
      return new Response(
        `<h1>HealthFit</h1><p>Allow ${new URL(auth.redirectUri).hostname} to read all indexed workouts including GPS on request?</p><form method="post"><input required type=password name=key placeholder="Owner key"><button>Allow</button></form>`,
        {
          headers: {
            "Content-Type": "text/html",
            "Cache-Control": "no-store",
            // Keep the Origin header on the form POST and send only the origin as referrer.
            "Referrer-Policy": "strict-origin",
            "Content-Security-Policy":
              "default-src 'none'; form-action 'self' https:; frame-ancestors 'none'",
          },
        },
      );
    if (
      req.method !== "POST" ||
      req.headers.get("Origin") !== e.ORIGIN ||
      !e.OWNER_KEY ||
      e.OWNER_KEY.length < 32
    )
      return deny();
    const digest = (x) =>
      crypto.subtle.digest("SHA-256", new TextEncoder().encode(x));
    if (
      !crypto.subtle.timingSafeEqual(
        await digest((await req.formData()).get("key")),
        await digest(e.OWNER_KEY),
      )
    )
      return deny();
    const { redirectTo } = await e.OAUTH_PROVIDER.completeAuthorization({
      request: auth,
      userId: "owner",
      scope: auth.scope,
      metadata: {},
      props: {},
    });
    return Response.redirect(redirectTo, 303);
  },
};
export default {
  async fetch(req, e, ctx) {
    try {
      const u = new URL(req.url);
      if (u.origin !== e.ORIGIN) return deny();
      if (u.pathname === driveWebhookPath)
        return await handleDriveNotification(req, e);
      if (u.pathname.startsWith("/internal/"))
        return await bridge(req, e, u.pathname.slice(10));
      const provider = new OAuthProvider({
        apiRoute: "/mcp",
        apiHandler,
        defaultHandler,
        authorizeEndpoint: "/authorize",
        tokenEndpoint: "/token",
        clientRegistrationEndpoint: "/register",
        resourceMetadata: { resource: e.ORIGIN + "/mcp" },
        scopesSupported: ["read"],
        allowTokenExchangeGrant: false,
        onError: () => undefined,
      });
      return await provider.fetch(req, e, ctx);
    } catch {
      return deny();
    }
  },
};
