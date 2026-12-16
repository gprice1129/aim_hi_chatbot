export {
  ChatbotOpts,
  ChatbotMode,
  Chatbot,
}

import {
  Model,
  ModelOpts,
  ModelMessage,
} from "#core/model.js";
import type { ToolCallSummary, ToolRound } from "#core/stream.js";
import { Memory } from "#core/memory.js";
import { BotFailure, type BotReply } from "#core/result.js";
import { ToolRegistry, type ToolCall } from "#core/tool.js";
import {
  empty_trace,
  note_model_call,
  note_tool_results,
  type BotTrace
} from "#core/trace.js";

import type { Logger } from "common";

// How many rounds of tool execution one reply may take before the bot gives up.
const DEFAULT_MAX_TOOL_ROUNDS = 8;

interface ChatbotMode {
  name: string;
  description: string;
  // The turn that opens a conversation in this mode, for modes that are started.
  prompt: string | null;
  context: string;
};

interface ChatbotOpts {
  model: Model;
  // Where the bot reports what happens while it replies.
  logger: Logger;
  modes?: Record<string, ChatbotMode>;
  init_memory?: Memory[];
  // Tools this bot may call. Omit for a bot that only converses.
  tools?: ToolRegistry;
  max_tool_rounds?: number;
}

class Chatbot {
  private _model: Model;
  private _logger: Logger;
  private _modes: Record<string, ChatbotMode> | null;
  private _current_mode: string | null;
  private _memories: Memory[];
  private _tools: ToolRegistry | null;
  private _max_tool_rounds: number;
  private _last_trace: BotTrace;
  private _last_tool_rounds: ToolRound[];

  constructor(opts: ChatbotOpts) {
    this._model = opts.model;
    this._logger = opts.logger;
    this._modes = opts.modes ?? null;
    this._current_mode = null;
    this._memories = opts.init_memory ?? []; // TODO: [memory] breaks abstraction
    this._tools = opts.tools ?? null;
    this._max_tool_rounds = opts.max_tool_rounds ?? DEFAULT_MAX_TOOL_ROUNDS;
    this._last_trace = empty_trace();
    this._last_tool_rounds = [];
  }

  /*
   * (void) => string | null
   * Gets the current mode ID or null if no mode is set
   * Pure
   * Public
   */
  public mode_id(): string | null {
    if (null === this._current_mode) return null;
    return this._current_mode;
  }

  /*
   * (void) => ChatbotMode | null
   * Gets the current mode or null if no mode is set
   * Pure
   * Public
   */
  public mode(): ChatbotMode | null {
    if (null === this._modes || null === this._current_mode) return null;
    return this._modes[this._current_mode];
  }

  /*
   * (string) => ChatbotMode | false
   * Attempts to set the current mode based on the provided mode key
   * Side Effect: Mutates internal mode state
   * Public
   */
  public set_mode(key: string): string | boolean {
    if (null === this._modes) return false;
    const selected_mode = this._modes[key];
    if (undefined === selected_mode) return false;
    this._current_mode = key;
    return this._current_mode;
  }

  /*
   * (string) => Memory
   * Constructs a Memory for the current Model
   * Pure
   * Public
   */
  public str_to_memory(str: string): Memory {
    return this._model.str_to_memory(str);
  }

  /*
   * (Memory) => void
   * Append a Memory to memories
   * Side Effect: Mutates memory state
   * Public
   */
  public add_memory(memory: Memory): void {
    this._memories.push(memory);
  }

  /*
   * (Memory) => void
   * Convers a string to a memory and appends to all memories
   * Side Effect: Mutates memory state
   * Public
   */
  public add_str_to_memory(str: string): void {
    this._memories.push(this._model.str_to_memory(str));
  }

  /*
   * (ModelOpts) => ModelMessage
   * Generate a message from the model based on memory state
   * Side Effect: Network calls to the model.
   * Public
   */
  public async gen_message(opts: ModelOpts): Promise<ModelMessage> {
    return this._model.gen_message(this._memories, opts);
  }

  public extract_content(msg: ModelMessage): string[] | false {
    return this._model.extract_content(msg);
  }

  /*
   * (void) => ToolRegistry | null
   * Pure
   * Public
   */
  public tools(): ToolRegistry | null {
    return this._tools;
  }

  /*
   * (void) => BotTrace
   * What happened during the most recent gen_reply. Empty before the first.
   * A copy, so the caller cannot alter the record.
   * Pure
   * Public
   */
  public trace(): BotTrace {
    return structuredClone(this._last_trace);
  }

  /*
   * (void) => ToolRound[]
   * The tool rounds of the most recent gen_reply, in order. Empty before the
   * first, and empty for a reply that used no tools. A copy, so the caller
   * cannot alter the record.
   * Pure
   * Public
   */
  public tool_rounds(): ToolRound[] {
    return structuredClone(this._last_tool_rounds);
  }

  /*
   * (ModelOpts) => BotReply
   * Generate a message and return a usable reply or a classified failure.
   *
   * When the bot has tools, this is the agentic loop for tool usage.
   * It returns only on a turn that stopped to reply or on the round cap.
   * A stream is honoured as ReplyStream describes.
   * Side Effect: network calls to the model; runs tools; mutates memory state;
   * logs each model call's token usage and a turn it could not use
   * Public
   */
  public async gen_reply(opts: ModelOpts): Promise<BotReply> {
    const stream = opts.stream;
    const abort_signal = stream?.abort_signal;
    const registry = this._tools;
    const offered = null === registry ? [] : registry.tools();
    const call_opts = offered.length > 0 ? { ...opts, tools: offered } : opts;
    // Assigned before the loop so an early return still leaves what happened.
    const trace = empty_trace();
    this._last_trace = trace;
    const tool_rounds: ToolRound[] = [];
    this._last_tool_rounds = tool_rounds;

    for (let round = 0; ; round++) {
      let msg: ModelMessage;
      try {
        msg = await this.gen_message(call_opts);
      } catch (err) {
        // An abort surfaces as a failed provider call, but it was the host's choice.
        const failure = abort_signal?.aborted ? BotFailure.CANCELLED : BotFailure.UNAVAILABLE;
        return { ok: false, error: { failure, cause: err } };
      }
      note_model_call(trace, msg);
      this._logger.info("model usage", { usage: msg.usage });

      if (null === registry || !this._model.wants_tools(msg)) {
        const content = this.extract_content(msg);
        if (false === content) return this._incomplete_reply(msg);
        return { ok: true, value: content };
      }

      const calls = this._model.extract_tool_calls(msg);
      if (0 === calls.length) return this._incomplete_reply(msg);
      if (round >= this._max_tool_rounds) {
        return { ok: false, error: { failure: BotFailure.TOOL_LIMIT } };
      }

      stream?.on_event({ type: "tool_calls", calls: calls.map(_summary) });
      let results;
      try {
        results = await registry.run_all(calls, abort_signal);
      } catch (err) {
        // Same as a cancelled provider call: the host asked to stop.
        if (abort_signal?.aborted) {
          return { ok: false, error: { failure: BotFailure.CANCELLED, cause: err } };
        }
        throw err;
      }
      note_tool_results(trace, round, calls, results);
      const tool_round: ToolRound = {
        text: _preface(msg),
        calls: calls.map((call, i) => ({
          name: call.name,
          input: call.input,
          ok: results[i].ok
        })),
      };
      tool_rounds.push(tool_round);
      stream?.on_event({ type: "tool_round", round: tool_round });
      // The request and its results enter memory together, once the tools
      // have run: the API rejects a transcript holding a tool request with no
      // answer, so a round that ends early must leave memory as it found it.
      this.add_memory(this._model.msg_to_memory(msg));
      this.add_memory(this._model.tool_results_to_memory(results));
    }
  }

  /*
   * (ModelMessage) => BotReply
   * The failure for a turn that holds nothing usable.
   * Side Effect: logs why the model stopped
   * Private
   */
  private _incomplete_reply(msg: ModelMessage): BotReply {
    this._logger.error("model reply incomplete", { stop_reason: msg.stop_reason });
    return { ok: false, error: { failure: BotFailure.INCOMPLETE } };
  }
}

/*
 * (ModelMessage) => string[]
 * The text blocks a turn wrote before asking for tools.
 * Pure
 * Private
 */
function _preface(msg: ModelMessage): string[] {
  return msg.content.flatMap((block) => "text" === block.type ? [block.text] : []);
}

/*
 * (ToolCall) => ToolCallSummary
 * Pure
 * Private
 */
function _summary(call: ToolCall): ToolCallSummary {
  return { name: call.name, input: call.input };
}
