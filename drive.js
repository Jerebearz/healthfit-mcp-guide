import { SignJWT, importPKCS8 } from "jose";

let cached;
export async function drive(e, path, options) {
  if (!cached || Date.now() > cached.until) {
    const sa = JSON.parse(e.GOOGLE_SA);
    const url = "https://oauth2.googleapis.com/token";
    const assertion = await new SignJWT({
      scope: "https://www.googleapis.com/auth/drive.readonly",
    })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(sa.client_email)
      .setAudience(url)
      .setIssuedAt()
      .setExpirationTime("15m")
      .sign(await importPKCS8(sa.private_key, "RS256"));
    const r = await fetch(url, {
      method: "POST",
      body: new URLSearchParams({
        assertion,
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      }),
    });
    if (!r.ok) throw Error("Drive OAuth HTTP " + r.status);
    cached = {
      token: (await r.json()).access_token,
      until: Date.now() + 3000000,
    };
  }
  const r = await fetch("https://www.googleapis.com/drive/v3" + path, {
    ...options,
    headers: { ...options?.headers, Authorization: "Bearer " + cached.token },
  });
  if (!r.ok) throw Error("Drive API HTTP " + r.status);
  return r;
}
