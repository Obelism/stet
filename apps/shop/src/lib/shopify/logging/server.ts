import { type HydrogenLogger, type LogContext, configureLogging } from "@shopify/hydrogen";

import type { WritableLogLevel } from "@/lib/shopify/logging/types";

const CONSOLE_METHODS = {
  debug: "debug",
  error: "error",
  fatal: "error",
  info: "info",
  trace: "debug",
  warn: "warn",
} as const;

function writeLog(level: WritableLogLevel, message: string, context?: LogContext) {
  const { error, scope = "shopify", ...details } = context ?? {};
  const args: unknown[] = [`[shopify:${level}:${scope}] ${message}`];
  if (error !== undefined) args.push(error);
  if (Object.keys(details).length > 0) args.push(details);
  console[CONSOLE_METHODS[level]](...args);
}

export const shopifyLogger: HydrogenLogger = {
  debug: (message, context) => writeLog("debug", message, context),
  error: (message, context) => writeLog("error", message, context),
  fatal: (message, context) => writeLog("fatal", message, context),
  info: (message, context) => writeLog("info", message, context),
  trace: (message, context) => writeLog("trace", message, context),
  warn: (message, context) => writeLog("warn", message, context),
};

export function configureShopifyLogging() {
  configureLogging({
    level: "info",
    logger: shopifyLogger,
  });
}
