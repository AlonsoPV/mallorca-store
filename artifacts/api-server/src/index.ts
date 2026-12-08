import { startOrderEmailWorker } from "./lib/order-emails";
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
  logger.error(
    {
      message: error instanceof Error ? error.message.slice(0, 200) : undefined,
    },
    "Failed to ensure critical database schema; refusing to start",
  );
  process.exit(1);
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  startOrderEmailWorker();
  startPaymentLinkInviteWorker();
});
