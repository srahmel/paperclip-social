import type { Buffer } from "node:buffer";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const api = "https://api.linkedin.com";
const uploadOrigin = "https://www.linkedin.com";

export type Image = {
  bytes: Buffer;
  mime: "image/png" | "image/jpeg";
  altText: string;
};

export class UncertainPublication extends Error {}

export function publishedPostId(url: unknown) {
  if (typeof url !== "string") return undefined;
  return /^https:\/\/www\.linkedin\.com\/feed\/update\/(urn:li:(?:share|ugcPost):\d+)\/$/.exec(url)?.[1];
}

async function request(fetcher: typeof fetch, url: string, init: RequestInit = {}) {
  return fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(20_000) });
}

function linkedinHeaders(token: string, version: string) {
  return {
    Authorization: `Bearer ${token}`,
    "Linkedin-Version": version,
    "X-Restli-Protocol-Version": "2.0.0",
    "Content-Type": "application/json",
  };
}

export async function getMember(fetcher: typeof fetch, token: string) {
  const response = await request(fetcher, `${api}/v2/userinfo`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(`LinkedIn identity check failed (HTTP ${response.status}). Check the token and its profile scope.`);
  const profile: { sub?: unknown; name?: unknown } = await response.json();
  if (typeof profile.sub !== "string" || !/^[\w-]+$/.test(profile.sub)) {
    throw new Error("LinkedIn did not return a usable member identity.");
  }
  return {
    urn: `urn:li:person:${profile.sub}`,
    name: typeof profile.name === "string" ? profile.name : profile.sub,
  };
}

export async function uploadImage(fetcher: typeof fetch, token: string, version: string, owner: string, image: Image) {
  const init = await request(fetcher, `${api}/rest/images?action=initializeUpload`, {
    method: "POST",
    headers: linkedinHeaders(token, version),
    body: JSON.stringify({ initializeUploadRequest: { owner } }),
  });
  if (!init.ok) throw new Error(`LinkedIn rejected image initialization (HTTP ${init.status}).`);
  const payload: { value?: { image?: unknown; uploadUrl?: unknown } } = await init.json();
  if (typeof payload.value?.uploadUrl !== "string" || typeof payload.value.image !== "string" ||
      !/^urn:li:image:[\w-]+$/.test(payload.value.image)) {
    throw new Error("LinkedIn did not return a usable image upload.");
  }
  const uploadUrl = new URL(payload.value.uploadUrl);
  if (uploadUrl.origin !== uploadOrigin || !uploadUrl.pathname.startsWith("/dms-uploads/") ||
      uploadUrl.username || uploadUrl.password) {
    throw new Error("LinkedIn returned an unexpected upload address.");
  }
  const response = await request(fetcher, uploadUrl.toString(), {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": image.mime },
    body: new Uint8Array(image.bytes),
  });
  if (!response.ok) throw new Error(`LinkedIn rejected the image upload (HTTP ${response.status}).`);
  return payload.value.image;
}

export async function createPost(fetcher: typeof fetch, token: string, version: string, author: string,
  commentary: string, media?: { id: string; altText: string }) {
  const body = {
    author,
    commentary,
    visibility: "PUBLIC",
    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
    ...(media && { content: { media } }),
  };
  let response: Response;
  try {
    response = await request(fetcher, `${api}/rest/posts`, {
      method: "POST",
      headers: linkedinHeaders(token, version),
      body: JSON.stringify(body),
    });
  } catch {
    throw new UncertainPublication("LinkedIn did not confirm the result. Check the profile before publishing again.");
  }
  if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 409) {
    throw new Error(`LinkedIn rejected the post (HTTP ${response.status}).`);
  }
  const id = response.headers.get("x-restli-id");
  if (response.status !== 201 || !id || !/^urn:li:(share|ugcPost):\d+$/.test(id)) {
    throw new UncertainPublication("LinkedIn did not confirm a post ID. Check the profile before publishing again.");
  }
  return { id, url: `${uploadOrigin}/feed/update/${id}/` };
}

export async function changePost(fetcher: typeof fetch, token: string, version: string,
  id: string, operation: { commentary: string } | { delete: true }) {
  const deleting = "delete" in operation;
  const headers = { ...linkedinHeaders(token, version), "X-RestLi-Method": deleting ? "DELETE" : "PARTIAL_UPDATE" };
  let response: Response;
  try {
    response = await request(fetcher, `${api}/rest/posts/${encodeURIComponent(id)}`, {
      method: deleting ? "DELETE" : "POST", headers,
      ...(deleting ? {} : { body: JSON.stringify({ patch: { $set: { commentary: operation.commentary } } }) }),
    });
  } catch {
    throw new Error("LinkedIn did not confirm the change. Check the original post before trying again.");
  }
  if (response.status !== 204) throw new Error(`LinkedIn did not confirm the change (HTTP ${response.status}). Check the original post.`);
}
