import express, { type Express, type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import { clerkMiddleware } from "@clerk/express";
import { publishableKeyFromHost } from "@clerk/shared/keys";
import {
  CLERK_PROXY_PATH,
  clerkProxyMiddleware,
  getClerkProxyHost,
} from "./middlewares/clerkProxyMiddleware";
import router from "./routes";
import { isAllowedCorsOrigin } from "./lib/cors-origins";
import { logger } from "./lib/logger";
import { securityHeaders } from "./lib/security-headers";

const app: Express = express();
app.set("trust proxy", 1);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0]?.replace(/(\/guest\/orders\/[^/]+\/)[^/]+/, "$1[redacted]"),
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());
app.use(securityHeaders);
app.use(
  cors({
    credentials: true,
    origin(origin, callback) {
      callback(null, isAllowedCorsOrigin(origin));
    },
  }),
);
app.use(
  express.json({
    // Careers CV is sent as base64 JSON; keep headroom for large PDFs.
    limit: "100mb",
    verify: (req, _res, buf) => {
      if (req.url?.includes("/webhooks/payments")) {
        (req as express.Request & { rawBody?: string }).rawBody = buf.toString("utf8");
      }
    },
  }),
);
app.use(express.urlencoded({ extended: true }));
app.use(
  clerkMiddleware((req) => ({
    publishableKey: publishableKeyFromHost(
      getClerkProxyHost(req) ?? "",
      process.env.CLERK_PUBLISHABLE_KEY,
    ),
  })),
);

app.get("/wp-content/uploads/2026/11/MallorcaNavidad.pdf", (_req, res) => {
  res.redirect(
    301,
    "https://pasteleria-mallorca.mx/api/menus/global/file?v=2026-11-03T20%3A15%3A33.928Z",
  );
});

app.use("/api", router);

app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const status = typeof (err as { status?: unknown })?.status === "number"
    ? (err as { status: number }).status
    : 500;
  logger.error({
    event: "unhandled_request_error",
    status,
    name: err instanceof Error ? err.name : undefined,
    message: err instanceof Error ? err.message.slice(0, 200) : undefined,
  }, "unhandled request error");
  res.status(status).json({
    error: status >= 500 ? "Internal server error" : ((err as { message?: string })?.message || "Request failed"),
  });
});

export default app;
