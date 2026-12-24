import { describe, it } from "node:test";
import * as assert from "node:assert/strict";

import { make_grant_reviewer, GrantReviewMode } from "#bot/grant_reviewer.js";
import { DEFAULT_CONTEXT_BUDGET } from "#core/context.js";
import { MockModel } from "#model/mock.js";
import { default_logger } from "common";
import { GRANT_REVIEW_PROMPTS, branch, leaf } from "../support/prompts.ts";

describe("GrantReviewer (via MockModel)", () => {
  it("offers every review mode, named as its prompt names it", () => {
    const reviewer = make_grant_reviewer(new MockModel({ reply: "ok" }), GRANT_REVIEW_PROMPTS, default_logger());
    for (const mode of Object.values(GrantReviewMode)) {
      assert.equal(reviewer.set_mode(mode), true, mode);
      assert.equal(reviewer.mode_prompt(), `Begin ${mode}.`);
    }
  });

  it("reviews under the composed mode with the documents filled in, opened by the mode's prompt", async () => {
    const mock = new MockModel({ reply: "ok" });
    const reviewer = make_grant_reviewer(mock, GRANT_REVIEW_PROMPTS, default_logger());
    reviewer.set_mode(GrantReviewMode.SCORED);
    reviewer.set_context({ rfa: "the rfa", proposal: "the proposal" });

    await reviewer.review();

    const call = mock.calls()[0];
    assert.equal(
      call.opts.system_prompt,
      "Review scored.\n\nRFA:\nthe rfa\n\nProposal:\nthe proposal\n\nBe rigorous.");
    assert.deepEqual(call.memories, [{ role: "user", content: "Begin scored." }]);
  });

  it("reports which documents it shortened, and none when they fit", () => {
    const reviewer = make_grant_reviewer(new MockModel({ reply: "ok" }), GRANT_REVIEW_PROMPTS, default_logger());
    reviewer.set_mode(GrantReviewMode.SCORED);
    const max_tokens = DEFAULT_CONTEXT_BUDGET.max_document_tokens;

    reviewer.set_context({ rfa: "x".repeat(4 * (max_tokens + 1)), proposal: "the proposal" });
    assert.deepEqual(reviewer.context_cuts(), {
      truncated: [{ part: "rfa", tokens: max_tokens + 1, max_tokens }],
      dropped_turns: 0,
    });

    reviewer.set_context({ rfa: "the rfa", proposal: "the proposal" });
    assert.deepEqual(reviewer.context_cuts(), { truncated: [], dropped_turns: 0 });
  });

  it("refuses prompts missing a review mode", () => {
    const prompts = branch("Reviewer", "{mode}", { standard: leaf("Standard", "Only one.") });
    assert.throws(
      () => make_grant_reviewer(new MockModel({ reply: "ok" }), prompts, default_logger()),
      /no mode 'summary'/);
  });
});
