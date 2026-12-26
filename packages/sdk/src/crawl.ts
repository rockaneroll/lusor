import { pause } from "./agent.js";
import type * as Lusor from "./api/index.js";
import type { CrawlTasksClient } from "./api/resources/crawlTasks/client/Client.js";
import type { BaseRequestOptions } from "./BaseClient.js";
import { LusorTimeoutError } from "./errors/index.js";

const FINISHED: ReadonlySet<Lusor.CrawlTaskStatus.Status> = new Set(["completed", "failed", "cancelled"]);

export interface CrawlWaitOptions extends BaseRequestOptions {
    /** Seconds between status reads. Default 5. */
    pollIntervalSeconds?: number;
    /** Seconds to wait for the crawl to end. Default 3600; 0 waits for as long as the task runs. */
    timeoutSeconds?: number;
}

/**
 * Wait for the crawl to end and return its last status: a failed or cancelled crawl is returned
 * with `success: false` and its `error`, not thrown.
 */
export async function waitForCrawl(
    crawl: CrawlTasksClient,
    id: string,
    options: CrawlWaitOptions = {},
): Promise<Lusor.CrawlTaskStatus> {
    const { pollIntervalSeconds = 5, timeoutSeconds = 3600, ...requestOptions } = options;
    const intervalMs = Math.max(pollIntervalSeconds, 1) * 1000;
    const deadlineMs = timeoutSeconds > 0 ? Date.now() + timeoutSeconds * 1000 : null;
    for (;;) {
        const status = await crawl.get({ id }, requestOptions);
        if (FINISHED.has(status.status)) return status;
        if (deadlineMs !== null && Date.now() + intervalMs > deadlineMs) {
            throw new LusorTimeoutError(
                `Crawl ${id} is still ${status.status} after ${timeoutSeconds}s; read it with getCrawlStatus(${JSON.stringify(id)}).`,
            );
        }
        await pause(intervalMs, requestOptions.abortSignal);
    }
}

/** Start a crawl and wait for it to end. */
export async function runCrawl(
    crawl: CrawlTasksClient,
    url: string,
    request: Omit<Lusor.CrawlTaskInput, "url"> = {},
    options: CrawlWaitOptions = {},
): Promise<Lusor.CrawlTaskStatus> {
    const started = await crawl.create({ ...request, url }, options);
    return waitForCrawl(crawl, started.id, options);
}
