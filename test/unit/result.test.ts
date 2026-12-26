import { describe, it } from "node:test";
import * as assert from "node:assert/strict";

import { BotFailure, bot_error_log_fields } from "#core/result.js";

describe("bot_error_log_fields", () => {
  it("describes an unavailable provider by what its call threw and how long it ran", () => {
    const thrown = new Error("upstream 503");

    assert.deepEqual(
      bot_error_log_fields({ failure: BotFailure.UNAVAILABLE, cause: thrown, duration_ms: 30_000 }),
      { failure: "unavailable", err: thrown, duration_ms: 30_000 });
  });

  it("describes an incomplete reply by why the model stopped", () => {
    assert.deepEqual(
      bot_error_log_fields({ failure: BotFailure.INCOMPLETE, stop_reason: "max_tokens" }),
      { failure: "incomplete", stop_reason: "max_tokens" });
  });

  it("describes a tool limit by the rounds that ran", () => {
    assert.deepEqual(
      bot_error_log_fields({ failure: BotFailure.TOOL_LIMIT, rounds: 8 }),
      { failure: "tool_limit", rounds: 8 });
  });

  it("describes a cancelled turn by what its call threw and how long it ran", () => {
    const thrown = new Error("upstream 503");

    assert.deepEqual(
      bot_error_log_fields({ failure: BotFailure.CANCELLED, cause: thrown, duration_ms: 1_200 }),
      { failure: "cancelled", err: thrown, duration_ms: 1_200 });
  });
});
