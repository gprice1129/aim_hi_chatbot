export { BotFailure, bot_error_log_fields };
export type {
  BotReply,
  BotError,
  ProviderUnavailable,
  IncompleteReply,
  ToolLimitReached,
  ReplyCancelled,
};

import type { LogFields, Result } from "common";

/*
 * How a bot turn reports what became of it.
 *
 * The failure arm carries a reason from a fixed set, plus what is known of
 * that reason. A bot does not log a failed turn: its host has to decide what
 * to show a person, so the host is handed everything worth reporting.
 */

// Represents reasons for a bot's failure to generate a response
enum BotFailure {
  UNAVAILABLE = "unavailable", // provider call threw: network / 429 / 5xx / timeout
  INCOMPLETE  = "incomplete",  // model produced no usable completion
  TOOL_LIMIT  = "tool_limit",  // model kept calling tools past the round cap
  CANCELLED   = "cancelled",   // the host aborted the reply, e.g. its client disconnected
}

// The provider call threw. Carries what it threw.
interface ProviderUnavailable {
  failure: BotFailure.UNAVAILABLE;
  cause: unknown;
}

// The model stopped without a usable reply. Carries why it stopped.
interface IncompleteReply {
  failure: BotFailure.INCOMPLETE;
  stop_reason: string | null;
}

// The model was still asking for tools at the round cap. Carries the rounds
// that ran.
interface ToolLimitReached {
  failure: BotFailure.TOOL_LIMIT;
  rounds: number;
}

// The host aborted the reply. Carries what the stopped call threw, which is a
// provider failure when one came after the abort.
interface ReplyCancelled {
  failure: BotFailure.CANCELLED;
  cause: unknown;
}

// Why a bot turn failed. Checking `failure` tells a host which of the four it
// holds, and so what else it carries.
type BotError = ProviderUnavailable | IncompleteReply | ToolLimitReached | ReplyCancelled;

type BotReply = Result<string[], BotError>;

/*
 * Idea: A failed turn as the fields of one log event, for a host that reports
 * every failure alike.
 *
 * (BotError) => LogFields
 * A host that answers each failure differently checks `failure` itself and
 * has no need of this.
 * Pure
 * Public
 */
function bot_error_log_fields(error: BotError): LogFields {
  switch (error.failure) {
    case BotFailure.UNAVAILABLE:
    case BotFailure.CANCELLED:
      return { failure: error.failure, err: error.cause };
    case BotFailure.INCOMPLETE:
      return { failure: error.failure, stop_reason: error.stop_reason };
    case BotFailure.TOOL_LIMIT:
      return { failure: error.failure, rounds: error.rounds };
  }
}
