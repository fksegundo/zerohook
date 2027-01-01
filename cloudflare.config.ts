import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig({
	worker: {
		name: "zerohook",
		compatibilityDate: "2025-12-01",
		entrypoint: "worker/index.ts",
		observability: {
			enabled: false,
		},
		assets: {
			notFoundHandling: "single-page-application",
			runWorkerFirst: [
				"/h/*",
				"/ws/*",
				"/api/*",
			],
		},
		env: {
			WEBHOOK_HUB: bindings.durableObject({
				/**
				 * cf migrate: `WEBHOOK_HUB` binds to `WebhookHub`, which this Worker exports. Use `exports.WebhookHub` from `cloudflare:workers` (or `ctx.exports.WebhookHub`) instead: it's typed, and in a Preview it stays inside the Preview. Then remove `WEBHOOK_HUB` from `worker.env`.
				 * @see https://developers.cloudflare.com/workers/runtime-apis/context/#exports
				 */
				worker: "zerohook",
				exportName: "WebhookHub",
			}),
		},
		exports: {
			WebhookHub: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
});
