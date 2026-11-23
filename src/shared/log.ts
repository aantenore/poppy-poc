// Structured logging. Credentials never reach the logs: headers and fields that may carry them
// are redacted (spec 10.2, guides "Handling secrets").
import pino, { type Logger } from "pino";

export const REDACT_PATHS = [
    "req.headers.authorization",
    "req.headers['poppy-session']",
    "req.headers.dpop",
    "req.headers.cookie",
    "res.headers['set-cookie']",
    "*.access_token",
    "*.refresh_token",
    "*.client_assertion",
    "*.code",
    "*.password",
];

export function createLogger(service: string, level = process.env.LOG_LEVEL ?? "info"): Logger {
    return pino({ name: service, level, redact: { paths: REDACT_PATHS, censor: "[redacted]" } });
}
