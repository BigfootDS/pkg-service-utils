# BigfootDS Service Utils

Reusable service-side utilities for BigfootDS microservices.

This package helps services apply the same request, error, and internal-caller conventions without copying helper code into each service. It is a package, not a service, and it does not own runtime data.

## To-Do List

- [x] Structured JSON-lines request logging
- [x] Profanity matching/normalisation helpers.
- [ ] Broad validation helpers
- [ ] Audit helpers
- [ ] Admin/operator bulk helpers


## Public Package Safety

This package is publicly published on NPM, so its contents must be safe for public-facing usage.

It should contain reusable code, public type definitions, and public convention constants only.

Do not put secrets, service-token values, private route policies, private diagnostics, account data, provider payloads, environment-specific URLs, live-ops configuration, audit records, or service-owned runtime data in this package.

Service-token helpers accept token values at runtime from the consuming service. Tokens should come from that service's environment or secret manager, never from this package.

## Installation

Install using the organisatio-scoped name like below: 

```sh
npm install @bigfootds/bigfootds-service-utils
```

## Request IDs

```ts
import {
	resolveRequestIdFromHeaders,
	writeRequestIdHeader
} from "@bigfootds/bigfootds-service-utils";

const metadata = resolveRequestIdFromHeaders(request.headers);

writeRequestIdHeader(response, metadata.requestId);
```

Inbound `x-request-id` values are accepted only when they are safe ASCII, 8-64 characters long, and contain letters, numbers, `.`, `_`, `:`, or `-`. Missing or unsafe values are replaced with a generated UUID.

## Standard Errors

```ts
import {
	ERROR_CODES
} from "@bigfootds/bigfootds-shared-data";
import {
	createServiceError,
	serializeServiceError
} from "@bigfootds/bigfootds-service-utils";

const error = createServiceError(ERROR_CODES.VALIDATION_FAILED, {
	message: "Display name is required.",
	safeDetails: { field: "displayName" },
	requestId: "req_123456"
});

const { httpStatus, body } = serializeServiceError(error);
```

Serialised errors include stable `error.code` values and safe messages. They do not include stack traces, causes, tokens, or private diagnostics.

## Service Tokens

```ts
import {
	verifyServiceTokenFromHeaders
} from "@bigfootds/bigfootds-service-utils";

const result = verifyServiceTokenFromHeaders(request.headers, {
	acceptedCallers: [
		{
			serviceId: "ms-auth",
			token: process.env.ACCEPT_MS_AUTH_SERVICE_TOKEN ?? ""
		}
	],
	allowedServiceIds: ["ms-auth"]
});

if (!result.ok) {
	console.log(result.errorCode);
}
```

Callers send tokens with `Authorization: Bearer <token>`. Caller identity comes from the existing `pkg-bigfoot-fetcher` `productName` header. Package-style identities such as `@bigfootds/ms-auth` are normalised to canonical Project IDs such as `ms-auth`.

## Express Adapters

The Express adapters use structural types, so this package does not require Express as a dependency.

```ts
import {
	requestIdMiddleware,
	serviceTokenMiddleware,
	standardErrorHandler
} from "@bigfootds/bigfootds-service-utils";

app.use(requestIdMiddleware());

app.post(
	"/internal/auth-user-deleted",
	serviceTokenMiddleware({
		acceptedCallers: [
			{
				serviceId: "ms-auth",
				token: process.env.ACCEPT_MS_AUTH_SERVICE_TOKEN ?? ""
			}
		],
		allowedServiceIds: ["ms-auth"]
	}),
	controller
);

app.use(standardErrorHandler());
```

## Structured Request Logging

Use the structured logger at the HTTP composition boundary, after the request-ID middleware and before routes. It writes one JSON object to standard output for each completed request, so a log collector can parse it without reading a human-formatted sentence.

```ts
import {
	createStructuredRequestLogger,
	requestIdMiddleware
} from "@bigfootds/bigfootds-service-utils";

app.use(requestIdMiddleware());
app.use(createStructuredRequestLogger({
	serviceName: "ms-userrelations"
}));
```

Every emitted record has `service`, `environment`, `requestId`, `method`, `path`, `statusCode`, and `responseTimeMs`. It also includes `contentLength`, `callerService`, and a known shared `failureCategory` when those values are available. Route templates are preferred. An unmatched request always uses the fixed `/unmatched` path marker, rather than any raw request path, query string, or fragment.

The logger never reads or writes request headers, request bodies, response bodies, bearer tokens, or error messages. Its request ID comes only from `requestIdMiddleware`'s canonical `request.bigfootds.requestId`; a misordered or missing request-ID middleware is recorded as `-`, not an inbound header value. A failure category is written only when it is a known `@bigfootds/bigfootds-shared-data` error code. This keeps accidental exception text and secret-derived strings out of request logs.

Logging is disabled by default when `NODE_ENV` is `test`. Services can pass `enabled: false` for tests that construct an app outside that environment. The older `createBigfootDSMorganLogger` export remains available for existing consumers, but new services should use `createStructuredRequestLogger`.

## Express 5 Compatibility

The Express adapters and structured logger use structural TypeScript types. Express is a development-only dependency here, not a runtime package dependency. `npm test` includes a TypeScript 6 fixture that compiles an Express 5.2 app using request IDs, structured logging, service-token middleware, and the standard error handler.

## Profanity And Restricted Words

Runtime profanity handling lives here, while the static word lists and metadata stay in `@bigfootds/bigfootds-shared-data`.

```ts
import {
	chatProfanityHandler,
	playerNameProfanityHandler
} from "@bigfootds/bigfootds-service-utils";

const chatHasProfanity = chatProfanityHandler.exists("I like big butts and I cannot lie");
const nameResult = playerNameProfanityHandler.check("BigfootDS_Admin");
```

Use the lower-level helpers when a service needs direct list matching or normalisation:

```ts
import {
	findProfanityListMatches,
	normalizeModerationText
} from "@bigfootds/bigfootds-service-utils";

const normalised = normalizeModerationText("  BigfootDS\tAdmin  ");
const matches = findProfanityListMatches(normalised);
```

## Package Boundary

`pkg-service-utils` depends on `@bigfootds/bigfootds-shared-data` for stable Project Definitions, error-code metadata, and shared response data shapes.

Do not copy shared data into this package. Do not make `pkg-shared-data` depend on this package.

The intended dependency direction is:

```text
microservice -> pkg-service-utils -> pkg-shared-data
```
