const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { describe, test } = require("node:test");
const {
	BIGFOOTDS_MORGAN_FORMAT,
	createBigfootDSMorganLogger,
	createStructuredRequestLogger,
	getMorganRequestIdToken,
	getStructuredRequestId,
	selectStructuredLogPath,
	UNMATCHED_REQUEST_ROUTE,
	shouldLogRequests
} = require("@bigfootds/bigfootds-service-utils");

function createCompletedResponse({ statusCode = 200, contentLength } = {}) {
	const response = new EventEmitter();
	response.statusCode = statusCode;
	response.getHeader = (name) => name === "content-length" ? contentLength : undefined;
	return response;
}

describe("request logging helpers", () => {
	test("provides a single-line BigfootDS Morgan format", () => {
		assert.equal(BIGFOOTDS_MORGAN_FORMAT.includes("\n"), false);
		assert.match(BIGFOOTDS_MORGAN_FORMAT, /Method :method/);
		assert.match(BIGFOOTDS_MORGAN_FORMAT, /URL :url/);
		assert.match(BIGFOOTDS_MORGAN_FORMAT, /Status :status/);
		assert.match(BIGFOOTDS_MORGAN_FORMAT, /ResponseTime :response-time ms/);
		assert.match(BIGFOOTDS_MORGAN_FORMAT, /UserAgent :user-agent/);
	});

	test("disables request logging in test environments by default", () => {
		assert.equal(shouldLogRequests("test"), false);
		assert.equal(shouldLogRequests("development"), true);
		assert.equal(shouldLogRequests("production"), true);
	});

	test("returns a no-op middleware when disabled", () => {
		const logger = createBigfootDSMorganLogger({ enabled: false });
		let nextCalled = false;

		logger({}, {}, () => {
			nextCalled = true;
		});

		assert.equal(nextCalled, true);
	});

	test("writes one parseable structured JSON record after a completed request", () => {
		const lines = [];
		const request = {
			method: "POST",
			originalUrl: "/api/v1/friends/abc123?invite=private-value",
			route: { path: "/friends/:friendId" },
			headers: { "x-request-id": "req_header" },
			bigfootds: {
				requestId: "req_context",
				startedAtMs: 100,
				serviceCaller: { serviceId: "ms-auth" },
				failureCategory: "validation_failed"
			}
		};
		const response = createCompletedResponse({ statusCode: 201, contentLength: "42" });
		const logger = createStructuredRequestLogger({
			serviceName: "ms-userrelations",
			environment: "production",
			nowMs: () => 175,
			writeLine: (line) => lines.push(line)
		});

		logger(request, response, () => {});
		response.emit("finish");
		response.emit("close");

		assert.equal(lines.length, 1);
		assert.deepEqual(JSON.parse(lines[0]), {
			service: "ms-userrelations",
			environment: "production",
			requestId: "req_context",
			method: "POST",
			path: "/friends/:friendId",
			statusCode: 201,
			responseTimeMs: 75,
			contentLength: 42,
			callerService: "ms-auth",
			failureCategory: "validation_failed"
		});
	});

	test("redacts query, headers, bodies, and unsafe failure categories", () => {
		const lines = [];
		const request = {
			method: "GET",
			url: "/search?access_token=not-for-logs&term=private-search",
			headers: { authorization: "Bearer not-for-logs" },
			body: { password: "not-for-logs" },
			bigfootds: {
				requestId: "req_123456",
				startedAtMs: 100,
				failureCategory: "database password not-for-logs"
			}
		};
		const response = createCompletedResponse({ statusCode: 500 });
		const logger = createStructuredRequestLogger({
			serviceName: "ms-userrelations",
			environment: "production",
			nowMs: () => 125,
			writeLine: (line) => lines.push(line)
		});

		logger(request, response, () => {});
		response.emit("finish");

		const line = lines[0];
		assert.deepEqual(JSON.parse(line), {
			service: "ms-userrelations",
			environment: "production",
			requestId: "req_123456",
			method: "GET",
			path: "/unmatched",
			statusCode: 500,
			responseTimeMs: 25
		});
		assert.equal(line.includes("not-for-logs"), false);
		assert.equal(line.includes("private-search"), false);
		assert.equal(line.includes("authorization"), false);
		assert.equal(line.includes("password"), false);
	});

	test("uses a fixed safe path when Express has not matched a route", () => {
		assert.equal(
			selectStructuredLogPath({
				originalUrl: "/private/secret-path?access_token=not-for-logs"
			}),
			UNMATCHED_REQUEST_ROUTE
		);
		assert.equal(
			selectStructuredLogPath({ url: "/another-secret-path" }),
			UNMATCHED_REQUEST_ROUTE
		);
	});

	test("uses only the canonical middleware request ID", () => {
		assert.equal(
			getStructuredRequestId({
				headers: { "x-request-id": "client-controlled-value" },
				bigfootds: { requestId: "req_canonical" }
			}),
			"req_canonical"
		);
		assert.equal(
			getStructuredRequestId({
				headers: { "x-request-id": "client-controlled-value" }
			}),
			"-"
		);
	});

	test("does not write records in test-mode disabled logging", () => {
		const lines = [];
		const response = createCompletedResponse();
		let nextCalled = false;
		const logger = createStructuredRequestLogger({
			serviceName: "ms-userrelations",
			enabled: false,
			writeLine: (line) => lines.push(line)
		});

		logger({}, response, () => {
			nextCalled = true;
		});
		response.emit("finish");

		assert.equal(nextCalled, true);
		assert.deepEqual(lines, []);
	});

	test("defaults to disabled logging when NODE_ENV is test", () => {
		const originalNodeEnv = process.env.NODE_ENV;
		process.env.NODE_ENV = "test";
		const lines = [];
		const response = createCompletedResponse();

		try {
			createStructuredRequestLogger({
				serviceName: "ms-userrelations",
				writeLine: (line) => lines.push(line)
			})({}, response, () => {});
			response.emit("finish");
		} finally {
			if (originalNodeEnv === undefined) {
				delete process.env.NODE_ENV;
			} else {
				process.env.NODE_ENV = originalNodeEnv;
			}
		}

		assert.deepEqual(lines, []);
	});

	test("resolves request IDs from BigfootDS context before headers", () => {
		assert.equal(
			getMorganRequestIdToken({
				bigfootds: { requestId: "req_context" },
				headers: { "x-request-id": "req_header" }
			}),
			"req_context"
		);
		assert.equal(
			getMorganRequestIdToken({
				headers: { "x-request-id": "req_header" }
			}),
			"req_header"
		);
		assert.equal(getMorganRequestIdToken({}), "-");
	});
});
