import { startOrderEmailWorker } from "./lib/order-emails";
import { startInventoryCommitWorker } from "./lib/inventory-commit-recovery";
import { startPaymentLinkInviteWorker } from "./lib/payments";
import app from "./app";
import { assertLocalDevAuthAllowed } from "./lib/local-dev-guard";
import { ensureCriticalSchema } from "./lib/ensure-critical-schema";
import { logger } from "./lib/logger";

assertLocalDevAuthAllowed();

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

try {
  await ensureCriticalSchema();
} catch (error) {
  // Prefer a live API that heals on first cart request over a hard boot loop.
  logger.error(
    {
      message: error instanceof Error ? error.message.slice(0, 200) : undefined,
    },
    "Critical schema ensure failed at boot; will retry on cart access",
  );
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  startOrderEmailWorker();
  startPaymentLinkInviteWorker();
  startInventoryCommitWorker();
});
