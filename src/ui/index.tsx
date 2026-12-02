import { useState, type ChangeEvent } from "react";
import { useHostNavigation, usePluginAction, type PluginPageProps } from "@paperclipai/plugin-sdk/ui";

type Review = {
  revision: string;
  member: string;
  status: "reviewed" | "sending" | "uncertain" | "published";
  url?: string;
};

type LocalImage = {
  base64: string;
  mime: "image/png" | "image/jpeg";
};

function readImage(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("The image could not be read."));
    reader.readAsDataURL(file);
  });
}

export function SocialPage({ context }: PluginPageProps) {
  return <Composer key={context.companyId ?? "global"} companyId={context.companyId} />;
}

function Composer({ companyId }: { companyId?: string | null }) {
  const identify = usePluginAction("who-am-i");
  const preview = usePluginAction("preview");
  const publish = usePluginAction("publish");
  const [text, setText] = useState("");
  const [image, setImage] = useState<LocalImage>();
  const [alt, setAlt] = useState("");
  const [review, setReview] = useState<Review>();
  const [userId, setUserId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [published, setPublished] = useState<string>();
  const payload = { companyId, commentary: text, ...(image && { image: { ...image, altText: alt } }) };

  async function act(operation: () => Promise<void>) {
    setMessage("");
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "This action could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  function onImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    setImage(undefined);
    setAlt("");
    setReview(undefined);
    if (!file) return;
    void act(async () => {
      const mime = file.type;
      if ((mime !== "image/png" && mime !== "image/jpeg") || file.size > 5 * 1024 * 1024) {
        throw new Error("Select a PNG or JPEG up to 5 MiB.");
      }
      setImage({ mime, base64: await readImage(file) });
    });
  }

  function reviewPost() {
    void act(async () => {
      setPublished(undefined);
      setReview(undefined);
      const result = await preview(payload) as Review;
      setReview(result);
      if (result.url) setPublished(result.url);
    });
  }

  function publishPost() {
    if (review?.status !== "reviewed" || busy) return;
    void act(async () => {
      const result = await publish({ ...payload, revision: review.revision }) as { url: string };
      setPublished(result.url);
      setReview({ ...review, status: "published" });
    });
  }

  if (!companyId) return <p>Choose a Paperclip company to open the LinkedIn publisher.</p>;

  return (
    <main className="mx-auto max-w-2xl space-y-5 p-6">
      <div>
        <h1 className="text-2xl font-semibold">Paperclip Social</h1>
        <p className="text-muted-foreground">Review a public post for your personal LinkedIn profile.</p>
      </div>
      <details>
        <summary>Publisher setup</summary>
        <ol className="list-decimal space-y-2 py-2 pl-5">
          <li>
            Open <a className="underline" href="https://www.linkedin.com/developers/apps" target="_blank" rel="noreferrer">LinkedIn My Apps</a>.
            On your app’s Products tab, enable Share on LinkedIn and Sign In with LinkedIn using OpenID Connect.
          </li>
          <li>
            Obtain a member access token with <code>w_member_social</code>, <code>openid</code>, and <code>profile</code>.
            If the <a className="underline" href="https://www.linkedin.com/developers/tools/oauth/token-generator" target="_blank" rel="noreferrer">Token Generator</a> is visible in your Developer Portal, select your app and 3-legged OAuth there.
            Otherwise, use LinkedIn’s <a className="underline" href="https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow" target="_blank" rel="noreferrer">authorization code flow</a> with your app’s own HTTPS callback.
            In either case, authorize with the personal LinkedIn profile that should publish. This plugin does not host the OAuth callback.
          </li>
          <li>
            Save the Access Token in this company’s Paperclip Secrets, then select that secret in the plugin
            configuration. When it expires, replace the value in the same secret.
          </li>
          <li>Use the ID below in the plugin’s Authorized Paperclip user ID field.</li>
        </ol>
        <button type="button" className="rounded border px-3 py-1" disabled={busy}
          onClick={() => void act(async () => setUserId((await identify({ companyId }) as { userId: string }).userId))}>
          Show my Paperclip user ID
        </button>
        {userId && <p><code>{userId}</code></p>}
      </details>
      {!review ? (
        <fieldset className="space-y-4" disabled={busy}>
          <label className="block space-y-1">
            <span>Post text</span>
            <textarea className="block w-full rounded border bg-background p-3" rows={9} maxLength={3000}
              value={text} onChange={event => setText(event.target.value)} />
          </label>
          <label className="block space-y-1">
            <span>Image (optional)</span>
            <input className="block" type="file" accept="image/png,image/jpeg" onChange={onImage} />
          </label>
          {image && (
            <label className="block space-y-1">
              <span>Image alt text</span>
              <input className="block w-full rounded border bg-background p-2" maxLength={300}
                value={alt} onChange={event => setAlt(event.target.value)} />
            </label>
          )}
          <button type="button" className="rounded border px-3 py-2" disabled={!text.trim() || Boolean(image && !alt.trim())}
            onClick={reviewPost}>Review LinkedIn post</button>
        </fieldset>
      ) : (
        <section className="space-y-4 rounded border p-4" aria-label="LinkedIn post preview">
          <h2 className="font-semibold">{review.member} · Public post</h2>
          <p className="whitespace-pre-wrap break-words">{text.trim()}</p>
          {image && <img className="max-h-96 max-w-full" src={`data:${image.mime};base64,${image.base64}`} alt={alt.trim()} />}
          {review.status === "reviewed" && (
            <button type="button" className="rounded bg-primary px-3 py-2 text-primary-foreground" disabled={busy}
              onClick={publishPost}>Approve and publish on LinkedIn</button>
          )}
          {(review.status === "sending" || review.status === "uncertain") &&
            <p>Paperclip cannot confirm the result of an earlier attempt. Check the LinkedIn profile before posting again.</p>}
          <button type="button" className="rounded border px-3 py-2" disabled={busy}
            onClick={() => { setReview(undefined); setPublished(undefined); setMessage(""); }}>Back to editor</button>
        </section>
      )}
      {busy && <p role="status">Working…</p>}
      {message && <p role="alert">{message}</p>}
      {published && <p role="status">Published. <a className="underline" href={published} target="_blank" rel="noreferrer">Open LinkedIn post</a></p>}
    </main>
  );
}

export function SocialSidebar() {
  const navigation = useHostNavigation();
  return <a className="block px-3 py-2 text-sm hover:bg-accent" {...navigation.linkProps("/social")}>Paperclip Social</a>;
}
