import express from "express";
import {
	createStructuredRequestLogger,
	requestIdMiddleware,
	serviceTokenMiddleware,
	standardErrorHandler
} from "@bigfootds/bigfootds-service-utils";

/**
 * Type-only consumer fixture for Express 5 and TypeScript 6.
 *
 * `pkg-service-utils` does not ship Express, so this fixture protects the
 * structural adapter contract against type regressions in the real consumer
 * combination used by BigfootDS microservices.
 */
const app = express();

app.use(requestIdMiddleware());
app.use(createStructuredRequestLogger({
	serviceName: "express5-fixture",
	enabled: false
}));
app.get(
	"/internal/example",
	serviceTokenMiddleware({
		acceptedCallers: [],
		allowedServiceIds: ["ms-auth"]
	}),
	(_request, response) => {
		response.status(204).end();
	}
);
app.use(standardErrorHandler());
