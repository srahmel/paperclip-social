import type { PaperclipPluginManifestV1 } from "@paperclipai/plugin-sdk";

const manifest: PaperclipPluginManifestV1 = {
  id: "srahmel.paperclip-social",
  apiVersion: 1,
  version: "0.1.0",
  displayName: "Paperclip Social",
  description: "Review and publish personal LinkedIn posts directly from Paperclip.",
  author: "Encurio",
  categories: ["connector"],
  capabilities: ["http.outbound", "secrets.read-ref", "plugin.state.read", "plugin.state.write", "ui.page.register", "ui.sidebar.register"],
  entrypoints: { worker: "./dist/worker.js", ui: "./dist/ui" },
  instanceConfigSchema: {
    type: "object",
    properties: {
      publisherUserId: { type: "string", title: "Authorized Paperclip user ID" },
      linkedinToken: {
        type: "object",
        format: "secret-ref",
        title: "LinkedIn access token secret",
        properties: {
          type: { const: "secret_ref" },
          secretId: { type: "string", format: "uuid" },
          version: { anyOf: [{ const: "latest" }, { type: "integer", minimum: 1 }] },
        },
        required: ["type", "secretId"],
      },
      linkedinApiVersion: { type: "string", title: "LinkedIn API version (YYYYMM)", default: "202608" },
    },
  },
  ui: {
    slots: [
      { type: "page", id: "social-page", routePath: "social", displayName: "Paperclip Social", exportName: "SocialPage" },
      { type: "sidebar", id: "social-link", displayName: "Paperclip Social", exportName: "SocialSidebar" },
    ],
  },
};

export default manifest;
