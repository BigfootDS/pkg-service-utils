import morgan, { type Options as MorganOptions } from "morgan";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	isKnownErrorCode,
	type GlobalErrorCode
} from "@bigfootds/bigfootds-shared-data";
import { REQUEST_ID_HEADER_NAME, getHeaderValue, type HeaderRecord } from "./requestIds";

/**
 * A completed HTTP request represented as one safe JSON log line.
 *
 * The record intentionally excludes request headers, request bodies, response
 * bodies, and error messages. Services can correlate requests through
 * `requestId` without turning their console logs into a second data store.
 */
export interface StructuredRequestLogRecord {
	/** Canonical service name supplied when the logger is configured. */
	readonly service: string;

	/** Runtime environment such as `development` or `production`. */
	readonly environment: string;

	/** Correlation ID installed by `requestIdMiddleware`. */
	readonly requestId: string;

	/** Completed request method. */
	readonly method: string;

	/** Route template when Express resolved one, otherwise `/unmatched`. */
	readonly path: string;

	/** Completed HTTP status code. */
	readonly statusCode: number;

	/** Whole milliseconds spent handling the request. */
	readonly responseTimeMs: number;

	/** Response `content-length` value when the server supplied a valid value. */
	readonly contentLength?: number;

	/** Authenticated service identity, never its declared header value or token. */
	readonly callerService?: string;

	/** Known shared error code attached by BigfootDS error middleware. */
	readonly failureCategory?: GlobalErrorCode;
}

/**
 * Minimum request shape used by the structural JSON-lines logger.
 *
 * It remains deliberately compatible with Express without importing Express at
 * runtime. Mount `requestIdMiddleware` first so the logger records the
 * canonical request ID. Without it, the record uses the safe `-` placeholder.
 */
export interface StructuredLoggerRequest extends MorganRequestIdSource {
	readonly method?: string;
	readonly route?: {
		readonly path?: unknown;
	};
	readonly bigfootds?: MorganRequestIdSource["bigfootds"] & {
		readonly startedAtMs?: number;
		readonly serviceCaller?: {
			readonly serviceId?: string;
		};
		readonly failureCategory?: unknown;
	};
}

/**
 * Fixed path marker used when Express has not resolved a route template.
 *
 * Logging a raw request target can expose identifiers or data embedded in a
 * path, so unmatched requests deliberately have no path detail.
 */
export const UNMATCHED_REQUEST_ROUTE = "/unmatched";

/**
 * Minimum response shape used by the structural JSON-lines logger.
 */
export interface StructuredLoggerResponse {
	readonly statusCode?: number;
	once?(eventName: "finish" | "close", listener: () => void): unknown;
	getHeader?(name: string): unknown;
}

export type StructuredRequestLogger = (
	request: StructuredLoggerRequest,
	response: StructuredLoggerResponse,
	next: (error?: unknown) => void
) => void;

/**
 * Options for creating a BigfootDS structured request logger.
 */
export interface StructuredRequestLoggerOptions {
	/** Service identifier included in every emitted record. */
	readonly serviceName: string;

	/** Environment label. Defaults to `NODE_ENV`, then `development`. */
	readonly environment?: string;

	/** Whether logging is enabled. It defaults to off under `NODE_ENV=test`. */
	readonly enabled?: boolean;

	/** Clock injection for deterministic tests and non-standard runtimes. */
	readonly nowMs?: () => number;

	/**
	 * Receives one JSON string for each completed request.
	 *
	 * The default uses `console.log`, which makes each call a JSON line on
	 * standard output. Writers should not throw because logging never changes an
	 * HTTP response.
	 */
	readonly writeLine?: (line: string) => void;
}

/**
 * Morgan token name for BigfootDS request IDs.
 */
export const MORGAN_REQUEST_ID_TOKEN_NAME = "bigfootds-request-id";

/**
 * Single-line Morgan format for BigfootDS microservice console logs.
 */
export const BIGFOOTDS_MORGAN_FORMAT = [
	":date[iso]",
	"RequestId :bigfootds-request-id,",
	"Method :method,",
	"URL :url,",
	"Status :status,",
	"ResponseBytes :res[content-length],",
	"ResponseTime :response-time ms,",
	"Referrer :referrer,",
	"UserAgent :user-agent"
].join(" ");

/**
 * Minimal request shape used by the request ID Morgan token.
 */
export interface MorganRequestIdSource {
	readonly headers?: HeaderRecord;
	readonly bigfootds?: {
		readonly requestId?: string;
	};
}

/**
 * Options for creating the BigfootDS Morgan request logger.
 */
export interface BigfootDSMorganOptions<
	Request extends IncomingMessage,
	Response extends ServerResponse
> extends MorganOptions<Request, Response> {
	/**
	 * Whether to create an active Morgan logger. Defaults to disabled in `NODE_ENV=test`.
	 */
	readonly enabled?: boolean;

	/**
	 * Morgan format string. Defaults to the BigfootDS single-line format.
	 */
	readonly format?: string;

	/**
	 * Whether to register BigfootDS custom Morgan tokens before creating the logger.
	 */
	readonly registerTokens?: boolean;
}

/**
 * Returns whether request logging should be active for an environment.
 */
export function shouldLogRequests(nodeEnv = process.env.NODE_ENV): boolean {
	return nodeEnv !== "test";
}

/**
 * Creates structural Express-compatible middleware that writes one safe JSON
 * record after each response finishes.
 *
 * The middleware does not read request bodies or request headers. It expects
 * `requestIdMiddleware` to run first, and only records an authenticated caller
 * or failure category when earlier BigfootDS middleware has supplied the safe
 * canonical value.
 */
export function createStructuredRequestLogger(
	options: StructuredRequestLoggerOptions
): StructuredRequestLogger {
	const enabled = options.enabled ?? shouldLogRequests();

	if (!enabled) {
		return (_request, _response, next) => {
			next();
		};
	}

	const nowMs = options.nowMs ?? Date.now;
	const environment = options.environment ?? process.env.NODE_ENV ?? "development";
	const writeLine = options.writeLine ?? console.log;

	return (request, response, next) => {
		const startedAtMs = request.bigfootds?.startedAtMs ?? nowMs();
		let logged = false;

		const writeCompletedRequest = () => {
			if (logged) {
				return;
			}

			logged = true;

			const record: StructuredRequestLogRecord = {
				service: options.serviceName,
				environment,
				requestId: getStructuredRequestId(request),
				method: request.method ?? "UNKNOWN",
				path: selectStructuredLogPath(request),
				statusCode: response.statusCode ?? 200,
				responseTimeMs: Math.max(0, nowMs() - startedAtMs),
				...getStructuredContentLength(response),
				...getStructuredCallerService(request),
				...getStructuredFailureCategory(request)
			};

			try {
				writeLine(JSON.stringify(record));
			} catch {
				// Observability must not change the completed request response.
			}
		};

		response.once?.("finish", writeCompletedRequest);
		response.once?.("close", writeCompletedRequest);
		next();
	};
}

/**
 * Selects the least sensitive useful path for a structured request record.
 *
 * Express route templates remove user-specific path values. If Express did not
 * resolve a route, the logger records `UNMATCHED_REQUEST_ROUTE` instead of any
 * portion of the raw request target.
 */
export function selectStructuredLogPath(request: StructuredLoggerRequest): string {
	const routePath = request.route?.path;

	if (typeof routePath === "string" && routePath.length > 0) {
		return routePath;
	}

	return UNMATCHED_REQUEST_ROUTE;
}

/**
 * Returns a safe shared error-code category when prior middleware attached one.
 *
 * Unknown strings are intentionally omitted rather than logged. This prevents
 * a developer accidentally treating an exception message, database value, or
 * secret-derived string as a log category.
 */
export function getStructuredFailureCategory(
	request: StructuredLoggerRequest
): Pick<StructuredRequestLogRecord, "failureCategory"> {
	const candidate = request.bigfootds?.failureCategory;

	return typeof candidate === "string" && isKnownErrorCode(candidate)
		? { failureCategory: candidate }
		: {};
}

/**
 * Reads only the canonical request ID installed by `requestIdMiddleware`.
 *
 * The logger never falls back to `x-request-id` directly because callers fully
 * control that header. A missing middleware installation is visible as `-`
 * without copying any inbound header value into the structured log.
 */
export function getStructuredRequestId(request: StructuredLoggerRequest): string {
	const requestId = request.bigfootds?.requestId;
	return typeof requestId === "string" && requestId.length > 0 ? requestId : "-";
}

function getStructuredContentLength(
	response: StructuredLoggerResponse
): Pick<StructuredRequestLogRecord, "contentLength"> {
	const value = response.getHeader?.("content-length");
	const contentLength = typeof value === "number"
		? value
		: typeof value === "string" && /^\d+$/.test(value)
			? Number(value)
			: undefined;

	return contentLength !== undefined && Number.isSafeInteger(contentLength) && contentLength >= 0
		? { contentLength }
		: {};
}

function getStructuredCallerService(
	request: StructuredLoggerRequest
): Pick<StructuredRequestLogRecord, "callerService"> {
	const serviceId = request.bigfootds?.serviceCaller?.serviceId;
	return typeof serviceId === "string" && serviceId.length > 0 ? { callerService: serviceId } : {};
}

/**
 * Gets the request ID value used by the BigfootDS Morgan token.
 */
export function getMorganRequestIdToken(request: MorganRequestIdSource): string {
	return request.bigfootds?.requestId
		?? getHeaderValue(request.headers, REQUEST_ID_HEADER_NAME)
		?? "-";
}

/**
 * Registers BigfootDS custom Morgan tokens on a Morgan-compatible instance.
 */
export function registerBigfootDSMorganTokens(morganInstance = morgan): void {
	morganInstance.token(MORGAN_REQUEST_ID_TOKEN_NAME, (request) => {
		return getMorganRequestIdToken(request as MorganRequestIdSource);
	});
}

/**
 * Creates a Morgan request logger configured for BigfootDS microservices.
 */
export function createBigfootDSMorganLogger<
	Request extends IncomingMessage = IncomingMessage,
	Response extends ServerResponse = ServerResponse
>(
	options: BigfootDSMorganOptions<Request, Response> = {}
): ReturnType<typeof morgan<Request, Response>> {
	const {
		enabled = shouldLogRequests(),
		format = BIGFOOTDS_MORGAN_FORMAT,
		registerTokens = true,
		...morganOptions
	} = options;

	if (!enabled) {
		return ((_request: Request, _response: Response, next: (error?: unknown) => void) => {
			next();
		}) as ReturnType<typeof morgan<Request, Response>>;
	}

	if (registerTokens) {
		registerBigfootDSMorganTokens();
	}

	return morgan<Request, Response>(format, morganOptions);
}
