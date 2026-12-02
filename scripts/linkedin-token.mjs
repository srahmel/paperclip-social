import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const port = 18768;
const scopes = "w_member_social openid profile";
const exchangeUrl = "https://www.linkedin.com/oauth/v2/accessToken";
const expireAfter = 10 * 60 * 1000;

function escapeHtml(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function page(response, status, content) {
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; form-action 'self' https://www.linkedin.com; base-uri 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Paperclip Social LinkedIn setup</title><main><h1>Paperclip Social LinkedIn setup</h1>${content}</main></html>`);
}

async function readForm(request) {
  let data = "";
  request.setEncoding("utf8");
  for await (const chunk of request) {
    data += chunk;
    if (data.length > 4096) throw new Error("Form too large");
  }
  return new URLSearchParams(data);
}

export function createOAuthSetupServer(fetcher = fetch) {
  const formNonce = randomBytes(32).toString("base64url");
  let pending;
  let started = false;
  const server = createServer({ requestTimeout: 15_000 }, async (request, response) => {
    const origin = `http://localhost:${server.address().port}`;
    const callback = `${origin}/login`;
    if (request.headers.host !== new URL(origin).host || !request.url?.startsWith("/")) {
      page(response, 400, "<p>Open the localhost address printed by the setup tool.</p>");
      return;
    }

    const url = new URL(request.url, origin);
    if (request.method === "GET" && url.pathname === "/") {
      page(response, 200, `<p>First add <code>${callback}</code> to the authorized redirect URLs in your LinkedIn app.</p>
        <form action="/authorize" method="post" autocomplete="off">
          <input type="hidden" name="nonce" value="${formNonce}">
          <p><label>LinkedIn Client ID <input name="clientId" required maxlength="200"></label></p>
          <p><label>LinkedIn Client Secret <input name="clientSecret" type="password" required maxlength="1000"></label></p>
          <button type="submit">Continue to LinkedIn</button>
        </form>`);
      return;
    }

    if (request.method === "POST" && url.pathname === "/authorize") {
      if (request.headers.origin !== origin || started) {
        page(response, 403, "<p>Open the setup page directly. Restart the tool to repeat an authorization.</p>");
        return;
      }

      try {
        const form = await readForm(request);
        const clientId = form.get("clientId")?.trim();
        const clientSecret = form.get("clientSecret")?.trim();
        if (form.get("nonce") !== formNonce || !clientId || !clientSecret || started) {
          page(response, 400, "<p>Check both fields and start from the setup page.</p>");
          return;
        }

        started = true;
        pending = { clientId, clientSecret, state: randomBytes(32).toString("base64url") };
        const authorization = new URL("https://www.linkedin.com/oauth/v2/authorization");
        authorization.search = new URLSearchParams({
          response_type: "code",
          client_id: clientId,
          redirect_uri: callback,
          state: pending.state,
          scope: scopes,
        });
        response.writeHead(303, { Location: authorization.toString(), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
        response.end();
      } catch {
        if (!response.destroyed) page(response, 400, "<p>The setup form could not be read.</p>");
      }
      return;
    }

    if (request.method !== "GET" || url.pathname !== "/login") {
      page(response, 404, "<p>Unknown setup page.</p>");
      return;
    }
    if (!pending || url.searchParams.get("state") !== pending.state) {
      page(response, 400, "<p>Invalid or already used login callback.</p>");
      return;
    }

    const credentials = pending;
    pending = undefined;
    try {
      const code = url.searchParams.get("code");
      if (url.searchParams.has("error") || !code) {
        page(response, 400, "<p>LinkedIn did not authorize this request. Check the redirect URL and enabled products before restarting the tool.</p>");
        return;
      }

      const result = await fetcher(exchangeUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: callback,
          client_id: credentials.clientId, client_secret: credentials.clientSecret }),
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
      if (!result.ok) {
        page(response, 502, `<p>LinkedIn declined the token exchange (HTTP ${result.status}). Check the client credentials and registered callback, then restart the tool.</p>`);
        return;
      }
      const data = await result.json();
      if (typeof data?.access_token !== "string" || !data.access_token) {
        page(response, 502, "<p>LinkedIn did not return an access token.</p>");
        return;
      }
      page(response, 200, `<p>Save this access token in your company's Paperclip Secrets, then close this tab.</p>
        <label>LinkedIn Access Token <textarea readonly rows="6" cols="72">${escapeHtml(data.access_token)}</textarea></label>`);
    } catch {
      page(response, 502, "<p>The direct connection to LinkedIn did not return a usable token. Restart the tool to try again.</p>");
    } finally {
      server.close();
    }
  });
  const expiry = setTimeout(() => {
    pending = undefined;
    server.close();
    server.closeAllConnections();
  }, expireAfter).unref();
  server.once("close", () => clearTimeout(expiry));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createOAuthSetupServer();
  server.on("error", () => {
    console.error(`Could not start the LinkedIn setup helper on localhost:${port}.`);
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`Open http://localhost:${port}/ on this computer within ten minutes.`);
  });
}
