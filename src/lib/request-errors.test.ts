import { describe, expect, it } from "vitest";
import { isUndecodableActionRequest } from "./request-errors";

describe("isUndecodableActionRequest", () => {
  it("matches React's decode failure on a Server Action request", () => {
    expect(isUndecodableActionRequest(new Error("Connection closed."), { routeType: "action" })).toBe(true);
  });

  it("reports the same message on any other kind of route", () => {
    for (const routeType of ["render", "route", "middleware", undefined]) {
      expect(isUndecodableActionRequest(new Error("Connection closed."), { routeType }), String(routeType)).toBe(false);
    }
  });

  it("reports every other action error", () => {
    for (const error of [
      new TypeError("Cannot read properties of undefined (reading 'get')"),
      new Error("Connection closed"),
      new Error("Connection closed. by peer"),
      "Connection closed.",
    ]) {
      expect(isUndecodableActionRequest(error, { routeType: "action" }), String(error)).toBe(false);
    }
  });
});
