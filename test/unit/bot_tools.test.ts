import { describe, it } from "node:test";
import * as assert from "node:assert/strict";

import { Chatbot } from "#core/bot.js";
import { MockModel } from "#model/mock.js";
import { ToolRegistry, ToolParamType } from "#core/tool.js";
import { BotFailure } from "#core/result.js";
import type { Tool, ToolInput, ToolOutcome } from "#core/tool.js";
import type { Memory } from "#core/memory.js";
import type { Model } from "#core/model.js";
import { LogLevel, default_logger, recording_logger } from "common";

// A tool that records what it was called with so the loop can be assert what
// the model asked for and what the bot ran.
function recorder(name: string, value = "tool output"): Tool & { seen: ToolInput[] } {
  const seen: ToolInput[] = [];
  return {
    name,
    description: `records calls to ${name}`,
    schema: {
      properties: { q: { type: ToolParamType.String, description: "a query" } },
      required: ["q"],
    },
    seen,
    async run(input: ToolInput): Promise<ToolOutcome> {
      seen.push(input);
      return { ok: true, value };
    },
  };
}

// Content blocks of a memory, for asserting the replayed transcript.
function blocks(memory: Memory): any[] {
  return Array.isArray(memory.content) ? memory.content as any[] : [];
}

describe("Chatbot tool loop", () => {
  it("runs a requested tool and returns the reply that follows it", async () => {
    const tool = recorder("kg_search", '{"hits":[{"id":"whisper"}]}');
    const model = new MockModel({
      replies: [
        { calls: [{ name: "kg_search", input: { q: "transcription" } }] },
        "Whisper runs locally.",
      ],
    });
    const bot = new Chatbot({ model, logger: default_logger(), tools: new ToolRegistry([tool]) });

    const reply = await bot.gen_reply({});

    assert.deepEqual(reply, { ok: true, value: ["Whisper runs locally."] });
    assert.deepEqual(tool.seen, [{ q: "transcription" }]);
    assert.equal(model.calls().length, 2);
  });

  it("offers its tools to the model on every call", async () => {
    const model = new MockModel({
      replies: [{ calls: [{ name: "kg_search", input: { q: "x" } }] }, "done"],
    });
    const bot = new Chatbot({ model, logger: default_logger(), tools: new ToolRegistry([recorder("kg_search")]) });

    await bot.gen_reply({ system_prompt: "be brief" });

    for (const call of model.calls()) {
      assert.deepEqual(call.opts.tools?.map((t) => t.name), ["kg_search"]);
      // Tools ride alongside the caller's opts rather than replacing them.
      assert.equal(call.opts.system_prompt, "be brief");
    }
  });

  it("replays the tool request and its results back to the model", async () => {
    const model = new MockModel({
      replies: [{ calls: [{ name: "kg_search", input: { q: "phi" } }] }, "done"],
    });
    const bot = new Chatbot({ model, logger: default_logger(), tools: new ToolRegistry([recorder("kg_search", "RESULT")]) });

    await bot.gen_reply({});

    // The provider requires its own tool_use block in the transcript before it
    // will accept the tool_result answering it.
    const second = model.calls()[1].memories;
    assert.equal(second.length, 2);
    assert.equal(second[0].role, "assistant");
    const request = blocks(second[0])[0];
    assert.equal(request.type, "tool_use");
    assert.equal(request.name, "kg_search");
    assert.equal(second[1].role, "user");
    const result = blocks(second[1])[0];
    assert.equal(result.type, "tool_result");
    assert.equal(result.tool_use_id, request.id);
    assert.equal(result.content, "RESULT");
    assert.equal("is_error" in result, false);
  });

  it("hands a failed tool call back to the model as an error result", async () => {
    const model = new MockModel({
      replies: [{ calls: [{ name: "kg_serch", input: {} }] }, "recovered"],
    });
    const bot = new Chatbot({ model, logger: default_logger(), tools: new ToolRegistry([recorder("kg_search")]) });

    const reply = await bot.gen_reply({});

    // A wrong tool name costs a turn, not the conversation.
    assert.deepEqual(reply, { ok: true, value: ["recovered"] });
    const result = blocks(model.calls()[1].memories[1])[0];
    assert.equal(result.is_error, true);
    assert.match(result.content, /Unknown tool 'kg_serch'/);
  });

  it("runs several tools requested in one turn", async () => {
    const search = recorder("kg_search", "hits");
    const get = recorder("kg_get", "nodes");
    const model = new MockModel({
      replies: [
        { calls: [{ name: "kg_search", input: { q: "a" } }, { name: "kg_get", input: { q: "b" } }] },
        "done",
      ],
    });
    const bot = new Chatbot({ model, logger: default_logger(), tools: new ToolRegistry([search, get]) });

    await bot.gen_reply({});

    assert.deepEqual(search.seen, [{ q: "a" }]);
    assert.deepEqual(get.seen, [{ q: "b" }]);
    const results = blocks(model.calls()[1].memories[1]);
    assert.equal(results.length, 2);
    assert.deepEqual(results.map((r) => r.content), ["hits", "nodes"]);
  });

  it("loops until the model stops asking for tools", async () => {
    const tool = recorder("kg_search");
    const model = new MockModel({
      replies: [
        { calls: [{ name: "kg_search", input: { q: "1" } }] },
        { calls: [{ name: "kg_search", input: { q: "2" } }] },
        { calls: [{ name: "kg_search", input: { q: "3" } }] },
        "answer",
      ],
    });
    const bot = new Chatbot({ model, logger: default_logger(), tools: new ToolRegistry([tool]) });

    const reply = await bot.gen_reply({});

    assert.deepEqual(reply, { ok: true, value: ["answer"] });
    assert.deepEqual(tool.seen.map((i) => i["q"]), ["1", "2", "3"]);
  });

  it("gives up once a model exceeds the tool round cap", async () => {
    const tool = recorder("kg_search");
    // Never stops asking: the fallback reply is a tool request too.
    const model = new MockModel({
      replies: Array.from({ length: 10 },
        () => ({ calls: [{ name: "kg_search", input: { q: "again" } }] })),
    });
    const max_tool_rounds = 2;
    const bot = new Chatbot({ model, logger: default_logger(), tools: new ToolRegistry([tool]), max_tool_rounds });

    const reply = await bot.gen_reply({});

    assert.deepEqual(
      reply, { ok: false, error: { failure: BotFailure.TOOL_LIMIT, rounds: max_tool_rounds } });
    assert.equal(bot.tool_rounds().length, max_tool_rounds);
    // Two rounds executed, and the third request is what trips the cap.
    assert.equal(tool.seen.length, 2);
    assert.equal(model.calls().length, 3);
  });

  it("treats a turn that asks for tools but lists none as incomplete", async () => {
    const model = new MockModel({ replies: [{ calls: [] }] });
    const bot = new Chatbot({ model, logger: default_logger(), tools: new ToolRegistry([recorder("kg_search")]) });

    const reply = await bot.gen_reply({});

    // The bot has nothing to run. Sending the turn back would get the same
    // empty request again.
    assert.deepEqual(
      reply, { ok: false, error: { failure: BotFailure.INCOMPLETE, stop_reason: "tool_use" } });
    assert.equal(model.calls().length, 1);
  });

  it("leaves an incomplete turn for its host to report", async () => {
    const { logger, events } = recording_logger();
    const model = new MockModel({ replies: [{ calls: [] }] });
    const bot = new Chatbot({ model, logger, tools: new ToolRegistry([recorder("kg_search")]) });

    await bot.gen_reply({});

    assert.deepEqual(events.map((event) => event.message), ["model call metrics"]);
  });

  it("hands its host a tool that threw, with what it threw, logs nothing of it, and carries on to a reply", async () => {
    const { logger, events } = recording_logger();
    const thrown = new Error("disk on fire");
    const boom: Tool = {
      ...recorder("boom"),
      async run(): Promise<ToolOutcome> { throw thrown; },
    };
    const model = new MockModel({
      replies: [{ calls: [{ name: "boom", input: { q: "x" } }] }, "Done."],
    });
    const bot = new Chatbot({ model, logger, tools: new ToolRegistry([boom]) });

    const reply = await bot.gen_reply({});

    assert.deepEqual(reply, { ok: true, value: ["Done."] });
    assert.deepEqual(bot.tool_failures(), [{ tool: "boom", round: 0, thrown }]);
    assert.equal(bot.tool_failures()[0].thrown, thrown);
    assert.deepEqual(events.map((event) => event.message), ["model call metrics", "model call metrics"]);
  });

  it("has no tool failures before a reply, nor after one whose tools all ran", async () => {
    const model = new MockModel({
      replies: [{ calls: [{ name: "kg_search", input: { q: "x" } }] }, "Done."],
    });
    const bot = new Chatbot({
      model, logger: default_logger(), tools: new ToolRegistry([recorder("kg_search")]),
    });
    assert.deepEqual(bot.tool_failures(), []);

    await bot.gen_reply({});

    assert.deepEqual(bot.tool_failures(), []);
  });

  it("logs a call its tool refused at debug, and hands the host nothing", async () => {
    const { logger, events } = recording_logger();
    const refuses: Tool = {
      ...recorder("refuses"),
      async run(): Promise<ToolOutcome> { return { ok: false, error: "no such node" }; },
    };
    const model = new MockModel({
      replies: [{ calls: [{ name: "refuses", input: { q: "x" } }] }, "Done."],
    });
    const bot = new Chatbot({ model, logger, tools: new ToolRegistry([refuses]) });

    await bot.gen_reply({});

    assert.deepEqual(events.filter((event) => "tool call rejected" === event.message), [{
      level: LogLevel.DEBUG,
      message: "tool call rejected",
      fields: { tool: "refuses", round: 0, reason: "no such node" },
    }]);
    assert.deepEqual(bot.tool_failures(), []);
  });

  it("logs a call to a tool that does not exist at debug, and hands the host nothing", async () => {
    const { logger, events } = recording_logger();
    const model = new MockModel({
      replies: [{ calls: [{ name: "invented", input: {} }] }, "Done."],
    });
    const bot = new Chatbot({ model, logger, tools: new ToolRegistry([recorder("kg_search")]) });

    await bot.gen_reply({});

    const rejected = events.filter((event) => "tool call rejected" === event.message);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].level, LogLevel.DEBUG);
    assert.equal(rejected[0].fields.tool, "invented");
    assert.match(String(rejected[0].fields.reason), /Unknown tool 'invented'/);
    assert.deepEqual(bot.tool_failures(), []);
  });

  it("reports each model call once, with its usage, its round, why it stopped and how long it took", async () => {
    const { logger, events } = recording_logger();
    const model = new MockModel({
      replies: [{ calls: [{ name: "kg_search", input: { q: "transcription" } }] }, "Done."],
    });
    const bot = new Chatbot({ model, logger, tools: new ToolRegistry([recorder("kg_search")]) });

    await bot.gen_reply({});

    assert.deepEqual(
      events.map((event) => [event.level, event.message]),
      [[LogLevel.INFO, "model call metrics"], [LogLevel.INFO, "model call metrics"]]);
    const [first, second] = events.map((event) => event.fields);
    assert.deepEqual(Object.keys(first), ["usage", "round", "stop_reason", "duration_ms"]);
    assert.deepEqual(
      [first.round, first.stop_reason, second.round, second.stop_reason],
      [0, "tool_use", 1, "end_turn"]);
    assert.ok(Number.isInteger(first.duration_ms) && Number(first.duration_ms) >= 0);
  });

  it("leaves a bot with no tools exactly as it was", async () => {
    const model = new MockModel({ reply: "plain reply" });
    const bot = new Chatbot({ model, logger: default_logger() });

    const reply = await bot.gen_reply({ system_prompt: "hello" });

    assert.deepEqual(reply, { ok: true, value: ["plain reply"] });
    assert.equal(model.calls().length, 1);
    assert.equal(model.calls()[0].opts.tools, undefined);
    assert.equal(bot.tools(), null);
  });

  it("traces the rounds, the tool calls and their outcomes", async () => {
    const model = new MockModel({
      replies: [{ calls: [{ name: "kg_search", input: { q: "phi" } }] }, "done"],
    });
    const bot = new Chatbot({ model, logger: default_logger(), tools: new ToolRegistry([recorder("kg_search", "RESULT")]) });

    await bot.gen_reply({});

    const trace = bot.trace();
    assert.equal(trace.rounds, 2);
    assert.deepEqual(trace.tool_calls, [
      { round: 0, name: "kg_search", input: { q: "phi" }, ok: true, result: "RESULT" },
    ]);
    // The mock reports zero tokens; the point is that usage is summed at all.
    assert.deepEqual(trace.usage, { input_tokens: 0, output_tokens: 0 });
  });

  it("traces a failed tool call with its error, and a plain reply with none", async () => {
    const model = new MockModel({
      replies: [{ calls: [{ name: "kg_serch", input: {} }] }, "recovered", "plain"],
    });
    const bot = new Chatbot({ model, logger: default_logger(), tools: new ToolRegistry([recorder("kg_search")]) });

    await bot.gen_reply({});
    const failed = bot.trace();
    assert.equal(failed.tool_calls[0].ok, false);
    assert.match(failed.tool_calls[0].result, /Unknown tool 'kg_serch'/);

    // Each reply starts a fresh trace and a fresh list of tool rounds.
    await bot.gen_reply({});
    assert.deepEqual(bot.trace(), {
      rounds: 1, tool_calls: [], usage: { input_tokens: 0, output_tokens: 0 },
    });
    assert.deepEqual(bot.tool_rounds(), []);
  });

  it("classifies a provider error during a tool loop as unavailable, and hands over what was thrown", async () => {
    const thrown = new Error("429 rate limited");
    const model = new MockModel({
      replies: [{ calls: [{ name: "kg_search", input: { q: "x" } }] }],
    });
    const failing = {
      ...model,
      str_to_memory: model.str_to_memory.bind(model),
      wants_tools: model.wants_tools.bind(model),
      extract_content: model.extract_content.bind(model),
      extract_tool_calls: model.extract_tool_calls.bind(model),
      msg_to_memory: model.msg_to_memory.bind(model),
      tool_results_to_memory: model.tool_results_to_memory.bind(model),
      gen_message: async (memories: Memory[], opts: any) => {
        if (memories.length > 0) throw thrown;
        return model.gen_message(memories, opts);
      },
    };
    const bot = new Chatbot({ model: failing, logger: default_logger(), tools: new ToolRegistry([recorder("kg_search")]) });

    const reply = await bot.gen_reply({});

    assert.ok(!reply.ok && BotFailure.UNAVAILABLE === reply.error.failure);
    assert.equal(reply.error.cause, thrown);
    assert.ok(Number.isInteger(reply.error.duration_ms) && reply.error.duration_ms >= 0);
  });

  it("streams text and announces each tool round before running it", async () => {
    const tool = recorder("kg_search");
    const model = new MockModel({
      replies: [
        { text: "Let me look.", calls: [{ name: "kg_search", input: { q: "phi" } }] },
        "Found it.",
      ],
    });
    const bot = new Chatbot({ model, logger: default_logger(), tools: new ToolRegistry([tool]) });
    const events: string[] = [];

    await bot.gen_reply({ stream: {
      on_event: (event) => {
        if ("text" === event.type) events.push(`text:${event.text}`);
        if ("tool_calls" === event.type) {
          events.push(`calls:${event.calls.map((c) => c.name)} ran:${tool.seen.length}`);
        }
        if ("tool_round" === event.type) {
          events.push(`round:${event.round.text} ok:${event.round.calls.map((c) => c.ok)}`);
        }
      },
      abort_signal: new AbortController().signal,
    } });

    // Calls are announced before the tools run, so a host can show progress
    // while they do; the round follows with the preface and the outcomes.
    assert.deepEqual(events, [
      "text:Let me look.",
      "calls:kg_search ran:0",
      "round:Let me look. ok:true",
      "text:Found it.",
    ]);
    assert.deepEqual(bot.tool_rounds(), [
      { text: ["Let me look."], calls: [{ name: "kg_search", input: { q: "phi" }, ok: true }] },
    ]);
    // A caller gets a copy of the record, not the record.
    bot.tool_rounds().pop();
    bot.trace().tool_calls.pop();
    assert.equal(bot.tool_rounds().length, 1);
    assert.equal(bot.trace().tool_calls.length, 1);
  });

  it("classifies a reply its host aborted as cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const bot = new Chatbot({ model: new MockModel(), logger: default_logger() });

    const reply = await bot.gen_reply({ stream: { on_event: () => {}, abort_signal: controller.signal } });

    assert.equal(reply.ok ? null : reply.error.failure, BotFailure.CANCELLED);
  });

  it("cancels while tools run when the host aborts", async () => {
    const controller = new AbortController();
    let started!: () => void;
    const seen_start = new Promise<void>((resolve) => { started = resolve; });
    const tool = {
      name: "slow",
      description: "hangs until the reply is cancelled",
      schema: { properties: {}, required: [] as string[] },
      async run() {
        started();
        // Never settles; run_all must lose to the abort signal.
        await new Promise(() => {});
        return { ok: true as const, value: "done" };
      },
    };
    const model = new MockModel({
      replies: [{ text: "Working.", calls: [{ name: "slow" }] }, "done"],
    });
    const bot = new Chatbot({ model, logger: default_logger(), tools: new ToolRegistry([tool]) });

    const pending = bot.gen_reply({ stream: { on_event: () => {}, abort_signal: controller.signal } });
    await seen_start;
    controller.abort();

    const reply = await pending;
    assert.ok(!reply.ok && BotFailure.CANCELLED === reply.error.failure);
    assert.ok(Number.isInteger(reply.error.duration_ms) && reply.error.duration_ms >= 0);
    assert.deepEqual(bot.tool_rounds(), []);

    // The cancelled round left no half-finished tool exchange behind: the next
    // reply sends the model the transcript as it was before the round.
    const next = await bot.gen_reply({});
    assert.equal(next.ok, true);
    assert.deepEqual(model.calls()[1].memories, []);
  });

  it("classifies an abort that lands mid-turn as cancelled, after the text so far", async () => {
    const controller = new AbortController();
    const model = new MockModel({ replies: [{ deltas: ["Part one, ", "part two."] }] });
    const bot = new Chatbot({ model, logger: default_logger() });
    const seen: string[] = [];

    const reply = await bot.gen_reply({ stream: {
      on_event: (event) => {
        if ("text" !== event.type) return;
        seen.push(event.text);
        controller.abort();
      },
      abort_signal: controller.signal,
    } });

    assert.equal(reply.ok ? null : reply.error.failure, BotFailure.CANCELLED);
    assert.deepEqual(seen, ["Part one, "]);
  });

  it("cancels in a later round and keeps the rounds that completed", async () => {
    const controller = new AbortController();
    const model = new MockModel({
      replies: [
        { text: "Looking.", calls: [{ name: "kg_search", input: { q: "phi" } }] },
        // The abort lands while the second turn streams, after the first
        // round's tools have run and their results are in.
        { deltas: ["Found ", "it."] },
      ],
    });
    const bot = new Chatbot({ model, logger: default_logger(), tools: new ToolRegistry([recorder("kg_search")]) });

    const reply = await bot.gen_reply({ stream: {
      on_event: (event) => {
        if ("text" === event.type && "Found " === event.text) controller.abort();
      },
      abort_signal: controller.signal,
    } });

    assert.equal(reply.ok ? null : reply.error.failure, BotFailure.CANCELLED);
    // The completed round is in the trace and in the transcript the second
    // model call was given.
    assert.equal(bot.tool_rounds().length, 1);
    const second_call = model.calls()[1];
    assert.equal(second_call.memories.length, 2);
    assert.deepEqual(blocks(second_call.memories[1]).map((b) => b.type), ["tool_result"]);
  });

  it("reports a provider failure as cancelled once the host has aborted", async () => {
    // The loop classifies by the signal, not by the error: once the host has
    // gone, nobody is waiting to hear that the provider also failed.
    const controller = new AbortController();
    const inner = new MockModel();
    const failing: Model = {
      ...inner,
      str_to_memory: (s) => inner.str_to_memory(s),
      extract_content: (m) => inner.extract_content(m),
      wants_tools: (m) => inner.wants_tools(m),
      extract_tool_calls: (m) => inner.extract_tool_calls(m),
      msg_to_memory: (m) => inner.msg_to_memory(m),
      tool_results_to_memory: (r) => inner.tool_results_to_memory(r),
      async gen_message() {
        controller.abort();
        throw new Error("upstream 503");
      },
    };
    const bot = new Chatbot({ model: failing, logger: default_logger() });

    const reply = await bot.gen_reply({ stream: { on_event: () => {}, abort_signal: controller.signal } });

    assert.ok(!reply.ok && BotFailure.CANCELLED === reply.error.failure);
    assert.match(String(reply.error.cause), /upstream 503/);
  });
});
