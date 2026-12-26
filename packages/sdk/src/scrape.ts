import { pause } from "./agent.js";
import type * as Lusor from "./api/index.js";
import type { ScrapeTasksClient } from "./api/resources/scrapeTasks/client/Client.js";
import type { BaseRequestOptions } from "./BaseClient.js";
import { LusorError, LusorTimeoutError } from "./errors/index.js";

export interface ScrapeWaitOptions extends BaseRequestOptions {
    /** Seconds between status reads. Default 2. */
    pollIntervalSeconds?: number;
    /** Seconds to wait for a document. Default 900; 0 waits for as long as the task runs. */
    timeoutSeconds?: number;
}

/** The document a completed scrape returns. */
export interface ScrapeDocument {
    markdown?: string;
    json?: Record<string, unknown>;
    /** The first screen's own picture, a PNG, when a screenshot was asked for: an `https` link valid up to 24 hours (never past the result's history deadline), or the picture inline as a `data:image/png;base64,…` URL. */
    screenshot?: string;
    /** Every screen read, top to bottom (PNGs, in the same form as `screenshot`), when `{ type: "screenshot", fullPage: true }` was asked for. */
    screenshots?: string[];
    metadata: Lusor.ScrapeMetadata;
}

/**
 * Wait for the task to stop changing status, and answer its document.
 *
 * A task that ended `failed` throws the reason it stopped (for a path the screen did not match, the step's own sentence)
 * instead of returning an empty document.
 */
export async function waitForScrape(
    scrape: ScrapeTasksClient,
    id: string,
    options: ScrapeWaitOptions = {},
): Promise<ScrapeDocument> {
    const { pollIntervalSeconds = 2, timeoutSeconds = 900, ...requestOptions } = options;
    const intervalMs = Math.max(pollIntervalSeconds, 1) * 1000;
    const deadlineMs = timeoutSeconds > 0 ? Date.now() + timeoutSeconds * 1000 : null;
    for (;;) {
        const status = await scrape.get({ id }, requestOptions);
        if (status.status === "completed") {
            if (!status.metadata || !("scrapeId" in status.metadata)) {
                throw new LusorError({ message: `Scrape ${id} completed without a document.` });
            }
            return {
                ...(status.markdown !== undefined ? { markdown: status.markdown } : {}),
                ...(status.json !== undefined ? { json: status.json } : {}),
                ...(status.screenshot !== undefined ? { screenshot: status.screenshot } : {}),
                ...(status.screenshots !== undefined ? { screenshots: status.screenshots } : {}),
                metadata: status.metadata,
            };
        }
        if (status.status === "failed" || status.status === "cancelled") {
            throw new LusorError({
                message:
                    status.error ??
                    `Scrape ${id} ended ${status.status}; read it with getScrapeStatus(${JSON.stringify(id)}).`,
            });
        }
        if (deadlineMs !== null && Date.now() + intervalMs > deadlineMs) {
            throw new LusorTimeoutError(
                `Scrape ${id} is still ${status.status} after ${timeoutSeconds}s; read it with getScrapeStatus(${JSON.stringify(id)}).`,
            );
        }
        await pause(intervalMs, requestOptions.abortSignal);
    }
}

/** Start a scrape and wait for its document. */
export async function runScrape(
    scrape: ScrapeTasksClient,
    url: string,
    request: Omit<Lusor.ScrapeTaskInput, "url"> = {},
    options: ScrapeWaitOptions = {},
): Promise<ScrapeDocument> {
    const started = await scrape.create({ ...request, url }, options);
    return waitForScrape(scrape, started.id, options);
}
