import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { Buffer } from "node:buffer";

const scopes = "w_member_social openid profile";
const authorizationUrl = "https://www.linkedin.com/oauth/v2/authorization";
const tokenUrl = "https://www.linkedin.com/oauth/v2/accessToken";

type OAuthClient = { id: string; secret: string; redirectUri: string };

export function authorizationLink(client: OAuthClient, state: string) {
  const url = new URL(authorizationUrl);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: client.id,
    redirect_uri: client.redirectUri,
    state,
    scope: scopes,
  }).toString();
  return url.toString();
}

export async function exchangeCode(fetcher: typeof fetch, client: OAuthClient, code: string) {
  return requestToken(fetcher, client, {
    grant_type: "authorization_code", code, redirect_uri: client.redirectUri,
  });
}

export async function refreshAccessToken(fetcher: typeof fetch, client: Omit<OAuthClient, "redirectUri">, refreshToken: string) {
  return requestToken(fetcher, client, { grant_type: "refresh_token", refresh_token: refreshToken });
}

async function requestToken(fetcher: typeof fetch, client: Omit<OAuthClient, "redirectUri">, grant: Record<string, string>) {
  let response: Response;
  try {
    response = await fetcher(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        ...grant,
        client_id: client.id,
        client_secret: client.secret,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Error("Paperclip could not reach LinkedIn to obtain an access token.");
  }
  if (!response.ok) {
    const reconnect = response.status === 400 || response.status === 401 || response.status === 403;
    throw new Error(`LinkedIn rejected the token request (HTTP ${response.status}).${reconnect ? " Reconnect under Company settings → Paperclip Social." : " Retry the connection check later."}`);
  }
  const body: { access_token?: unknown; expires_in?: unknown; refresh_token?: unknown; refresh_token_expires_in?: unknown } | null =
    await response.json().catch(() => null);
  if (typeof body?.access_token !== "string" || !body.access_token || typeof body.expires_in !== "number" ||
      !Number.isSafeInteger(body.expires_in) || body.expires_in <= 0) {
    throw new Error("LinkedIn returned an incomplete access token. Start the connection again.");
  }
  const now = Date.now();
  const refreshToken = typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : undefined;
  const refreshTtl = body.refresh_token_expires_in;
  return {
    token: body.access_token,
    expiresAt: now + body.expires_in * 1000,
    refreshToken,
    refreshExpiresAt: typeof refreshTtl === "number" && Number.isSafeInteger(refreshTtl) && refreshTtl > 0
      ? now + refreshTtl * 1000 : undefined,
  };
}

type SealedToken = { iv: string; tag: string; ciphertext: string };

function encryptionKey(secret: string, context: string) {
  return Buffer.from(hkdfSync("sha256", secret, "srahmel.paperclip-social/oauth", context, 32));
}

export function sealToken(token: string, secret: string, context: string): SealedToken {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(secret, context), iv);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") };
}

export function openToken(value: SealedToken, secret: string, context: string) {
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(secret, context), Buffer.from(value.iv, "base64"));
  decipher.setAuthTag(Buffer.from(value.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(value.ciphertext, "base64")), decipher.final()]).toString("utf8");
}
