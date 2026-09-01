const assert = require("node:assert/strict");
const { once } = require("node:events");
const { describe, test } = require("node:test");
const express = require("express");
const {
	createStructuredRequestLogger,
	requestIdMiddleware
} = require("@bigfootds/bigfootds-service-utils");

describe("Express 5 consumer compatibility", () => {
	test("runs the structural request middleware against a completed Express response", async (context) => {
		const app = express();
		let resolveLog;
		const completedLog = new Promise((resolve) => {
			resolveLog = resolve;
		});

		app.use(requestIdMiddleware());
		app.use(createStructuredRequestLogger({
			serviceName: "express5-fixture",
			environment: "test",
			enabled: true,
			writeLine: (line) => resolveLog(JSON.parse(line))
		}));
		app.get("/people/:personId", (_request, response) => {
			response.status(204).end();
		});

		const server = app.listen(0, "127.0.0.1");
		context.after(() => server.close());
		await once(server, "listening");
		const { port } = server.address();
		const response = await fetch(
			`http://127.0.0.1:${port}/people/example-person?access_token=not-for-logs`,
			{ headers: { "x-request-id": "req_express5" } }
		);
		const log = await completedLog;

		assert.equal(response.status, 204);
		assert.equal(response.headers.get("x-request-id"), "req_express5");
		assert.deepEqual(log, {
			service: "express5-fixture",
			environment: "test",
			requestId: "req_express5",
			method: "GET",
			path: "/people/:personId",
			statusCode: 204,
			responseTimeMs: log.responseTimeMs
		});
		assert.equal(Number.isInteger(log.responseTimeMs), true);
		assert.equal(log.responseTimeMs >= 0, true);
	});
});
