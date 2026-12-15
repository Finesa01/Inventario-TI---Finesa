import { createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";
import { corsRejection, requestSizeRejection, secureResponse } from "./lib/http-security.server";
import { observeRequest } from "./lib/telemetry.server";

const handler = createStartHandler(defaultStreamHandler);
export default {
  async fetch(request: Request) {
    return observeRequest(request, async () => {
      const rejected = corsRejection(request) || (await requestSizeRejection(request));
      return secureResponse(request, rejected || (await handler(request)));
    });
  },
};
