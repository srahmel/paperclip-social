import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useHostNavigation, usePluginAction, type PluginDetailTabProps, type PluginPageProps } from "@paperclipai/plugin-sdk/ui";
import { useCoordinatorSidebarLink } from "./coordinator-sidebar-link.js";

type Review = {
  revision: string;
  member: string;
  status: "reviewed" | "sending" | "uncertain" | "published";
  url?: string;
  image?: LocalImage & { altText: string };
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

export function LinkedInTaskTab({ context }: PluginDetailTabProps) {
  return <Composer key={`${context.companyId}:${context.entityId}`} companyId={context.companyId} issueId={context.entityId} />;
}

type TaskInputs = {
  documents: { key: string; title: string | null }[];
  attachments: { id: string; name: string | null }[];
  receipt: { url: string } | null;
};

type ConnectionStatus = {
  status: "unconfigured" | "disconnected" | "manual" | "connected" | "expired";
  memberName?: string;
  expiresAt?: number;
  refreshExpiresAt?: number;
};

function PublisherSetup({ companyId }: { companyId: string }) {
  const identify = usePluginAction("who-am-i");
  const status = usePluginAction("linkedin-connection");
  const start = usePluginAction("linkedin-oauth-start");
  const complete = usePluginAction("linkedin-oauth-complete");
  const initialized = useRef(false);
  const [userId, setUserId] = useState<string>();
  const [connection, setConnection] = useState<ConnectionStatus>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [returned, setReturned] = useState(false);
  const pageUrl = typeof window === "undefined" ? "" : `${window.location.origin}${window.location.pathname}`;

  async function act(operation: () => Promise<void>) {
    setMessage("");
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "LinkedIn setup could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    const url = new URL(window.location.href);
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    const error = url.searchParams.get("error");
    if (code !== null || state !== null || error !== null) {
      setReturned(true);
      for (const key of ["code", "state", "error", "error_description"]) url.searchParams.delete(key);
      window.history.replaceState(window.history.state, "", url);
      void act(async () => {
        if (error || !code || !state) {
          setConnection(await status({ companyId }) as ConnectionStatus);
          throw new Error("LinkedIn did not authorize this request. Check the app permissions and try again.");
        }
        try {
          setConnection(await complete({ companyId, code, state, pageUrl }) as ConnectionStatus);
        } catch (error) {
          setConnection(await status({ companyId }) as ConnectionStatus);
          throw error;
        }
      });
    } else {
      void act(async () => setConnection(await status({ companyId }) as ConnectionStatus));
    }
  }, [companyId, complete, pageUrl, status]);

  function connect() {
    void act(async () => {
      const { url } = await start({ companyId, pageUrl }) as { url: string };
      const destination = new URL(url);
      if (destination.origin !== "https://www.linkedin.com" || destination.pathname !== "/oauth/v2/authorization") {
        throw new Error("Paperclip did not receive a valid LinkedIn sign-in link.");
      }
      window.location.assign(destination.href);
    });
  }

  return (
    <details open={returned || (connection != null && connection.status !== "connected" && connection.status !== "manual") || undefined}>
      <summary>Publisher setup</summary>
      <ol className="list-decimal space-y-2 py-2 pl-5">
        <li>
          Under <a className="underline" href="https://www.linkedin.com/developers/apps" target="_blank" rel="noreferrer">LinkedIn My Apps</a>,
          enable Share on LinkedIn and Sign In with LinkedIn using OpenID Connect for your app.
          On the Auth tab, add the exact HTTPS redirect URL shown below.
        </li>
        <li>
          In Paperclip Secrets, save your LinkedIn Client Secret. In the plugin configuration, select that
          secret and enter your LinkedIn Client ID, the redirect URL, and your Paperclip user ID.
        </li>
        <li>Return here and choose Connect LinkedIn. Sign in with the personal profile that should publish.</li>
      </ol>
      <label className="block space-y-1">
        <span>LinkedIn redirect URL</span>
        <input className="block w-full rounded border bg-background p-2" value={pageUrl} readOnly />
      </label>
      <div className="flex flex-wrap gap-2 py-2">
        <button type="button" className="rounded border px-3 py-1" disabled={busy}
          onClick={() => void act(async () => setUserId((await identify({ companyId }) as { userId: string }).userId))}>
          Show my Paperclip user ID
        </button>
        <button type="button" className="rounded border px-3 py-1" disabled={busy || !pageUrl.startsWith("https://")}
          onClick={connect}>{connection?.status === "connected" ? "Reconnect LinkedIn" : "Connect LinkedIn"}</button>
      </div>
      {userId && <p><code>{userId}</code></p>}
      {message && <p role="alert">{message}</p>}
      {busy && <p role="status">Checking LinkedIn setup…</p>}
      {connection?.status === "connected" && <p role="status">Connected as {connection.memberName}. {connection.refreshExpiresAt
        ? `Automatic renewal available until ${new Date(connection.refreshExpiresAt).toLocaleDateString()}.`
        : `Reconnect by ${new Date(connection.expiresAt!).toLocaleDateString()}.`}</p>}
      {connection?.status === "expired" && <p role="status">The LinkedIn connection expired or its app changed. Reconnect to publish.</p>}
      {connection?.status === "manual" && <p role="status">Using a manually configured LinkedIn token.</p>}
    </details>
  );
}

type PostManagement = { revision: string; commentary?: string; deleted: boolean };

function PublishedPost({ companyId, issueId, url }: { companyId: string; issueId?: string; url: string }) {
  const load = usePluginAction("post-management");
  const manage = usePluginAction("manage-published-post");
  const [mode, setMode] = useState<"edit" | "delete">();
  const [post, setPost] = useState<PostManagement>();
  const [commentary, setCommentary] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const target = { companyId, issueId, url };
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    let active = true;
    void loadRef.current({ companyId, issueId, url }).then(result => {
      if (active && (result as PostManagement).deleted) setPost(result as PostManagement);
    }).catch(() => {
      // The explicit controls surface actionable errors.
    });
    return () => { active = false; };
  }, [companyId, issueId, url]);

  async function act(operation: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try { await operation(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Could not manage the LinkedIn post."); }
    finally { setBusy(false); }
  }

  function open(next: "edit" | "delete") {
    void act(async () => {
      const current = await load(target) as PostManagement;
      setPost(current);
      setCommentary(current.commentary ?? "");
      setMode(next);
    });
  }

  function save() {
    if (!post || !mode || busy) return;
    void act(async () => {
      const updated = await manage({ ...target, revision: post.revision, operation: mode,
        ...(mode === "delete" ? { confirmDelete: true } : { commentary }),
      }) as PostManagement;
      setPost(updated);
      setMode(undefined);
      setMessage(updated.deleted ? "LinkedIn post deleted." : "LinkedIn post text updated.");
    });
  }

  if (post?.deleted) return <p role="status">LinkedIn post deleted.</p>;
  return (
    <section className="space-y-3 rounded border p-4" aria-label="Published LinkedIn post">
      <a className="underline" href={url} target="_blank" rel="noreferrer">Open LinkedIn post</a>
      {!mode ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded border px-3 py-2" disabled={busy} onClick={() => open("edit")}>Edit post text</button>
          <button type="button" className="rounded border px-3 py-2 text-destructive" disabled={busy} onClick={() => open("delete")}>Delete post</button>
        </div>
      ) : (
        <fieldset className="space-y-3" disabled={busy}>
          {mode === "edit" ? (
            <label className="block space-y-1">
              <span>New public post text</span>
              {post?.commentary === undefined && <span className="block text-sm text-muted-foreground">Open the original post to read its current text.</span>}
              <textarea className="block w-full rounded border bg-background p-3" rows={8} maxLength={3000}
                value={commentary} onChange={event => setCommentary(event.target.value)} />
            </label>
          ) : <p>Delete this published post permanently from LinkedIn?</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={`rounded border px-3 py-2 ${mode === "delete" ? "text-destructive" : ""}`}
              disabled={mode === "edit" && !commentary.trim()} onClick={save}>
              {mode === "delete" ? "Confirm deletion" : "Save text on LinkedIn"}
            </button>
            <button type="button" className="rounded border px-3 py-2" onClick={() => { setMode(undefined); setMessage(""); }}>Cancel</button>
          </div>
        </fieldset>
      )}
      {busy && <p role="status">Working…</p>}
      {message && <p role="status">{message}</p>}
    </section>
  );
}

function Composer({ companyId, issueId }: { companyId?: string | null; issueId?: string }) {
  const navigation = useHostNavigation();
  const loadInputs = usePluginAction("task-inputs");
  const loadDocument = usePluginAction("task-document");
  const preview = usePluginAction("preview");
  const publish = usePluginAction("publish");
  const [text, setText] = useState("");
  const [image, setImage] = useState<LocalImage>();
  const [alt, setAlt] = useState("");
  const [review, setReview] = useState<Review>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [published, setPublished] = useState<string>();
  const [inputs, setInputs] = useState<TaskInputs>();
  const [document, setDocument] = useState<{ key: string; version: string }>();
  const [attachmentId, setAttachmentId] = useState("");
  const initialized = useRef(false);
  const payload = issueId ? {
    companyId, issueId, commentary: text, documentKey: document?.key, documentVersion: document?.version,
    attachmentId: attachmentId || undefined, altText: alt,
  } : { companyId, commentary: text, ...(image && { image: { ...image, altText: alt } }) };

  function refreshTaskInputs() {
    return act(async () => setInputs(await loadInputs({ companyId, issueId }) as TaskInputs));
  }

  useEffect(() => {
    if (!companyId || !issueId || initialized.current) return;
    initialized.current = true;
    void refreshTaskInputs();
  }, [companyId, issueId]);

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

  function selectDocument(key: string) {
    if (!key) {
      setDocument(undefined);
      return;
    }
    void act(async () => {
      const { body, version } = await loadDocument({ companyId, issueId, documentKey: key }) as { body: string; version: string };
      setDocument({ key, version });
      setText(body);
    });
  }

  function publishPost() {
    if (review?.status !== "reviewed" || busy) return;
    void act(async () => {
      const result = await publish({ ...payload, revision: review.revision }) as { url: string };
      setPublished(result.url);
      setInputs(current => current && { ...current, receipt: { url: result.url } });
      setReview({ ...review, status: "published" });
    });
  }

  if (!companyId) return <p>Choose a Paperclip company to open the LinkedIn publisher.</p>;

  const previewImage = review?.image ?? (image && { ...image, altText: alt });
  const needsAltText = Boolean((image || attachmentId) && !alt.trim());
  const publicationUrl = published ?? inputs?.receipt?.url;
  return (
    <section className="mx-auto max-w-2xl space-y-5 p-6">
      <div>
        <h1 className="text-2xl font-semibold">{issueId ? "Publish to LinkedIn" : "Paperclip Social"}</h1>
        <p className="text-muted-foreground">Review a public post for your personal LinkedIn profile.</p>
      </div>
      {issueId ? (
        <>
          <a className="underline" {...navigation.linkProps("/social")}>Manage LinkedIn connection</a>
        </>
      ) : <PublisherSetup companyId={companyId} />}
      {!review ? (
        <fieldset className="space-y-4" disabled={busy}>
          {issueId && (
            <div className="space-y-2">
              <label className="block space-y-1">
                <span>Task document</span>
                <select className="block w-full rounded border bg-background p-2" value={document?.key ?? ""}
                  disabled={!inputs} onChange={event => selectDocument(event.target.value)}>
                  <option value="">Write or edit the post below</option>
                  {inputs?.documents.map(({ key, title }) => <option key={key} value={key}>{title || key}</option>)}
                </select>
              </label>
              {document && <button type="button" className="rounded border px-3 py-1" onClick={() => selectDocument(document.key)}>Reload task document</button>}
              {!inputs && <button type="button" className="rounded border px-3 py-1" onClick={refreshTaskInputs}>Reload task sources</button>}
            </div>
          )}
          <label className="block space-y-1">
            <span>Post text</span>
            <textarea className="block w-full rounded border bg-background p-3" rows={9} maxLength={3000}
              value={text} onChange={event => setText(event.target.value)} />
          </label>
          {issueId ? (
            <label className="block space-y-1">
              <span>Task image (optional, PNG or JPEG up to 5 MiB)</span>
              <select className="block w-full rounded border bg-background p-2" value={attachmentId} disabled={!inputs}
                onChange={event => { setAttachmentId(event.target.value); setAlt(""); }}>
                <option value="">No image</option>
                {inputs?.attachments.map(({ id, name }, index) => <option key={id} value={id}>{name || `Image ${index + 1}`}</option>)}
              </select>
            </label>
          ) : <label className="block space-y-1">
            <span>Image (optional)</span>
            <input className="block" type="file" accept="image/png,image/jpeg" onChange={onImage} />
          </label>}
          {(image || attachmentId) && (
            <label className="block space-y-1">
              <span>Image alt text</span>
              <input className="block w-full rounded border bg-background p-2" maxLength={300}
                value={alt} onChange={event => setAlt(event.target.value)} />
            </label>
          )}
          <button type="button" className="rounded border px-3 py-2" disabled={!text.trim() || Array.from(text.trim()).length > 3000 || needsAltText || Boolean(issueId && !inputs)}
            onClick={reviewPost}>Review LinkedIn post</button>
          {Array.from(text.trim()).length > 3000 && <p>Shorten the post to 3,000 characters to continue.</p>}
        </fieldset>
      ) : (
        <section className="space-y-4 rounded border p-4" aria-label="LinkedIn post preview">
          <h2 className="font-semibold">{review.member} · Public post</h2>
          <p className="whitespace-pre-wrap break-words">{text.trim()}</p>
          {previewImage && <img className="max-h-96 max-w-full" src={`data:${previewImage.mime};base64,${previewImage.base64}`} alt={previewImage.altText.trim()} />}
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
      {publicationUrl && <PublishedPost key={publicationUrl} companyId={companyId} issueId={issueId} url={publicationUrl} />}
    </section>
  );
}

const coordinatorLabel = () => "Paperclip Social";

export function CoordinatorSocialLink() {
  useCoordinatorSidebarLink("/social", coordinatorLabel, "M4 5h16v12H9l-5 4V5ZM8 9h8M8 13h5");
  return null;
}


export function SocialSidebar() {
  const navigation = useHostNavigation();
  return <a className="block px-3 py-2 text-sm hover:bg-accent" {...navigation.linkProps("/social")}>Paperclip Social</a>;
}
