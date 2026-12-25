import { describe, it } from "node:test";
import * as assert from "node:assert/strict";

import { make_ally, AllyMode } from "#bot/ally.js";
import { MockModel } from "#model/mock.js";
import { ToolRegistry } from "#core/tool.js";
import type { Tool } from "#core/tool.js";
import type { Memory } from "#core/memory.js";
import { DEFAULT_CONTEXT_BUDGET } from "#core/context.js";
import type { DocumentContext, HistorySource, ProjectContextSource } from "#core/context.js";
import { UpdateSectionTool } from "#tools/document.js";
import { DocumentAuthor, default_logger, empty_document, type DocumentTemplate } from "common";
import { ALLY_PROMPTS, branch, leaf } from "../support/prompts.ts";

// Ally's prompts with an opening turn declared on the mode it starts in.
const OPENING_PROMPTS = branch("Ally", "You are Ally.\n\n{mode}", {
  general: leaf("General", "Interview the user.", "Begin. Ask your first question."),
});

const TEMPLATE: DocumentTemplate = {
  id: "irb-test",
  title: "Test Protocol",
  sections: [{
    metadata: { id: "aims", title: "Specific aims", required: true },
    guidance: { model: "The aims.", user: "What the study will find out." },
  }],
};

// An empty document from TEMPLATE, as Ally reads it and as the tool writes it.
function document_in_hand(): DocumentContext {
  return {
    template: TEMPLATE,
    document: empty_document(TEMPLATE, [DocumentAuthor.USER, DocumentAuthor.ASSISTANT]),
  };
}

function history_of(...turns: Memory[]): HistorySource {
  return { load: async () => turns };
}
function no_project(): ProjectContextSource {
  return { load: async () => null };
}
function tool_named(name: string): Tool {
  return {
    name,
    description: `stub ${name}`,
    schema: { properties: {}, required: [] },
    async run() { return { ok: true, value: "" }; },
  };
}

describe("Ally.respond (via MockModel)", () => {
  it("returns the model's reply", async () => {
    const mock = new MockModel({ reply: "ally says hi" });
    const ally = make_ally(mock, ALLY_PROMPTS, default_logger());
    const reply = await ally.respond(history_of(), no_project(), "hello");
    assert.deepEqual(reply, { ok: true, value: ["ally says hi"] });
  });

  it("generates once, under the Ally system prompt, with history then the live turn last", async () => {
    const mock = new MockModel({ reply: "ok" });
    const ally = make_ally(mock, ALLY_PROMPTS, default_logger());
    const history = history_of(
      { role: "user", content: "earlier question" },
      { role: "assistant", content: "earlier answer" },
    );

    await ally.respond(history, no_project(), "the new message");

    assert.equal(mock.calls().length, 1);
    const call = mock.calls()[0];
    // Ally's root composed with its default mode reaches the model as the system prompt.
    assert.ok(
      call.opts.system_prompt !== undefined
        && call.opts.system_prompt.startsWith("You are Ally.\n\nBe general."),
      "expected the composed Ally system prompt");
    // Prior turns are replayed, and the live message is the final turn.
    assert.ok(call.memories.some((m) => m.content === "earlier question"));
    assert.deepEqual(
      call.memories[call.memories.length - 1],
      { role: "user", content: "the new message" });
  });

  it("offers its tools to the model when given any", async () => {
    const mock = new MockModel({ reply: "ok" });
    const ally = make_ally(mock, ALLY_PROMPTS, default_logger(), new ToolRegistry([tool_named("kg_search")]));

    await ally.respond(history_of(), no_project(), "hello");

    assert.deepEqual(mock.calls()[0].opts.tools?.map((t) => t.name), ["kg_search"]);
  });

  it("exposes the tools that threw during its last respond", async () => {
    const thrown = new Error("disk on fire");
    const boom: Tool = { ...tool_named("boom"), async run() { throw thrown; } };
    const mock = new MockModel({ replies: [{ calls: [{ name: "boom", input: {} }] }, "ok"] });
    const ally = make_ally(mock, ALLY_PROMPTS, default_logger(), new ToolRegistry([boom]));

    await ally.respond(history_of(), no_project(), "hello");

    assert.deepEqual(ally.tool_failures(), [{ tool: "boom", round: 0, thrown }]);
  });

  it("exposes the trace of its last respond", async () => {
    const mock = new MockModel({ reply: "ok" });
    const ally = make_ally(mock, ALLY_PROMPTS, default_logger());

    await ally.respond(history_of(), no_project(), "hello");

    assert.equal(ally.trace().rounds, 1);
    assert.deepEqual(ally.trace().tool_calls, []);
  });

  it("reports no cuts before it has responded, nor when everything fits", async () => {
    const ally = make_ally(new MockModel({ reply: "ok" }), ALLY_PROMPTS, default_logger());
    assert.deepEqual(ally.context_cuts(), { truncated: [], dropped_turns: 0 });

    await ally.respond(history_of(), no_project(), "hello");

    assert.deepEqual(ally.context_cuts(), { truncated: [], dropped_turns: 0 });
  });

  it("reports what its last respond cut from the context", async () => {
    const ally = make_ally(new MockModel({ reply: "ok" }), ALLY_PROMPTS, default_logger());
    const long_message = "x".repeat(4 * (DEFAULT_CONTEXT_BUDGET.max_message_tokens + 1));

    await ally.respond(history_of(), no_project(), long_message);

    assert.deepEqual(ally.context_cuts().truncated, [{
      part: "message",
      tokens: DEFAULT_CONTEXT_BUDGET.max_message_tokens + 1,
      max_tokens: DEFAULT_CONTEXT_BUDGET.max_message_tokens,
    }]);
  });

  it("offers no tools when given none", async () => {
    const mock = new MockModel({ reply: "ok" });

    await make_ally(mock, ALLY_PROMPTS, default_logger()).respond(history_of(), no_project(), "hello");

    assert.equal(mock.calls()[0].opts.tools, undefined);
  });

  it("reads the document it is given each turn, and writes it through the tool it is offered", async () => {
    const mock = new MockModel({
      replies: [
        { calls: [{ name: "update_section", input: { section_id: "aims", content: "1. Measure X" } }] },
        "I've drafted the aims.",
      ],
    });
    const context = document_in_hand();
    const tool = new UpdateSectionTool(context);
    const ally = make_ally(mock, ALLY_PROMPTS, default_logger(), new ToolRegistry([tool]), context);

    const reply = await ally.respond(history_of(), no_project(), "We measure X.");

    assert.deepEqual(reply, { ok: true, value: ["I've drafted the aims."] });
    const system = mock.calls()[0].opts.system_prompt ?? "";
    assert.ok(system.startsWith("You are Ally.\n\nBe general.\n\nThe document being written"));
    assert.ok(system.includes("### Specific aims (id: aims, required)\nBelongs here: The aims.\nNot written yet."));
    assert.equal(tool.document().sections["aims"].text, "1. Measure X");
    assert.equal(tool.document().revision, 1);
  });

  it("composes no document when given none", async () => {
    const mock = new MockModel({ reply: "ok" });

    await make_ally(mock, ALLY_PROMPTS, default_logger()).respond(history_of(), no_project(), "hello");

    assert.ok(!(mock.calls()[0].opts.system_prompt ?? "").includes("The document being written"));
  });

  it("runs under the mode it is given, and opens with that mode's turn", async () => {
    const mock = new MockModel({ reply: "Welcome." });
    const context = document_in_hand();
    const tool = new UpdateSectionTool(context);
    const ally = make_ally(
      mock, ALLY_PROMPTS, default_logger(), new ToolRegistry([tool]), context,
      AllyMode.DOCUMENT_BUILDER);

    await ally.respond(history_of(), no_project(), null);

    const system = mock.calls()[0].opts.system_prompt ?? "";
    assert.ok(system.startsWith("You are Ally.\n\nBuild the document.\n\nThe document being written"));
    assert.deepEqual(mock.calls()[0].memories, [{ role: "user", content: "Begin the document." }]);
  });

  it("speaks first from the prompt's opening turn when given no message", async () => {
    const mock = new MockModel({ reply: "Welcome. What is the study about?" });
    const ally = make_ally(mock, OPENING_PROMPTS, default_logger());

    const reply = await ally.respond(history_of(), no_project(), null);

    assert.deepEqual(reply, { ok: true, value: ["Welcome. What is the study about?"] });
    assert.deepEqual(
      mock.calls()[0].memories, [{ role: "user", content: "Begin. Ask your first question." }]);
  });

  it("takes the user's message over the opener when given both", async () => {
    const mock = new MockModel({ reply: "ok" });

    await make_ally(mock, OPENING_PROMPTS, default_logger()).respond(history_of(), no_project(), "hello");

    assert.deepEqual(mock.calls()[0].memories, [{ role: "user", content: "hello" }]);
  });

  it("refuses to speak first under a prompt that declares no opening turn", async () => {
    const mock = new MockModel({ reply: "ok" });
    const ally = make_ally(mock, ALLY_PROMPTS, default_logger());

    await assert.rejects(() => ally.respond(history_of(), no_project(), null), /no opening turn/);
    assert.equal(mock.calls().length, 0);
  });
});

describe("make_ally", () => {
  it("refuses prompts that lack the mode Ally starts in", () => {
    const mock = new MockModel({ reply: "ok" });
    assert.throws(() => make_ally(mock, leaf("Ally", "No modes."), default_logger()), /general/);
  });

  it("refuses prompts that lack the mode it is given", () => {
    const mock = new MockModel({ reply: "ok" });
    const prompts = branch("Ally", "You are Ally.\n\n{mode}", {
      general: leaf("General", "Be general."),
    });
    assert.throws(
      () => make_ally(mock, prompts, default_logger(), undefined, undefined, AllyMode.DOCUMENT_BUILDER),
      /document_builder/);
  });
});
