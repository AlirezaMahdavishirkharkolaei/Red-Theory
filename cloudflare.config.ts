import { bindings, defineConfig, defineWorker, triggers } from "cf/config";
import { createWorkersCacheConfig } from "@vinext/cloudflare/cache/config";

const cache = await createWorkersCacheConfig();

/**
 * Red Theory platform — Cloudflare Worker definition.
 *
 * Everything the app needs at runtime is declared here: the D1 database,
 * the R2 bucket for case documents and article attachments, outbound
 * email, cron triggers and the secrets the app reads. Values that change
 * per deployment (recipient addresses, AI model) are editable later from
 * the admin panel; the text bindings below are only first-run defaults.
 */
export default defineConfig({
  worker: defineWorker({
    ...cache,
    name: "red-theory",
    // Custom entry: hands HTTP traffic to vinext and adds the cron
    // (`scheduled`) and inbound-mail (`email`) handlers.
    entrypoint: "./worker/index.ts",
    compatibilityDate: "2026-11-17",
    compatibilityFlags: ["nodejs_compat"],
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    triggers: [
      // 06:00 UTC on the 1st of every month — monthly outreach report.
      triggers.scheduled({ schedule: "0 6 1 * *" }),
      // Hourly 05:00–17:00 UTC — Resmî Gazete check. The 07:00 run does the
      // daily job instead (one trigger for both: the free plan allows five
      // per account).
      triggers.scheduled({ schedule: "0 5-17 * * *" }),
    ],
    observability: { enabled: true },
    env: {
      ...cache.env,
      ASSETS: bindings.assets(),
      IMAGES: bindings.images(),

      // Bound by ID: "red-theory-db" was created by the first deploy, and a
      // name-only binding makes later deploys abort on config drift.
      DB: bindings.d1({ id: "514a740b-c9bb-4bce-89cc-80fcd80d9123" }),
      // Optional: enable R2 on the account and uncomment for larger uploads.
      // FILES: bindings.r2({ name: "redtheory-files" }),
      EMAIL: bindings.sendEmail(),

      // First-run defaults (overridable in Admin → Settings).
      // Public origin, used in e-mail links and metadata. Change it when a custom domain is added.
      SITE_URL: bindings.text("https://redtheorync.com"),
      MAIL_FROM: bindings.text("no-reply@redtheory.law"),
      AI_PROVIDER: bindings.text("gemini"),
      AI_MODEL: bindings.text("gemini-3.8-flash"),

      // Secrets are NOT declared here so a deploy never blocks on them.
      // Set them after the first deploy in the dashboard (Settings →
      // Variables and Secrets) or with `cf workers secrets put`:
      //   ADMIN_SETUP_TOKEN — needed once, to create the first admin
      //   GEMINI_API_KEY    — enables the AI features
      //   AUTH_SECRET       — optional; one is generated and stored in D1 if unset
    },
  }),
});
