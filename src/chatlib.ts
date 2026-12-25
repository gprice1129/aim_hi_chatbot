/*
 * The exposed interface of the chatbot package.
 */

export {
  make_ally,
  AllyMode,
  ALLY_MODES,
} from "#bot/ally.js";

export {
  make_grant_reviewer,
  GrantReviewMode,
  GRANT_REVIEW_MODES,
} from "#bot/grant_reviewer.js";

export {
  make_chat_summarizer,
  CHAT_SUMMARY_MODES,
} from "#bot/chat_summarizer.js";

export type {
  ChatSummarizer,
} from "#bot/chat_summarizer.js";

export {
  load_prompts,
} from "#prompts/prompts.js";

export type {
  PromptRequirements,
} from "#prompts/prompts.js";

export type {
  PromptNode,
} from "#prompts/prompt_tree.js";

export {
  ToolRegistry,
  tool_failure_log_fields,
} from "#core/tool.js";

export type {
  ToolFailure,
} from "#core/tool.js";

export {
  make_knowledge_graph_tools,
} from "#tools/knowledge_graph.js";

export {
  UpdateSectionTool,
} from "#tools/document.js";

export {
  SetTitleTool,
} from "#tools/chat_title.js";

export {
  BotFailure,
  bot_error_log_fields,
} from "#core/result.js";

export type {
  BotError,
  BotReply,
  ProviderUnavailable,
  IncompleteReply,
  ToolLimitReached,
  ReplyCancelled,
} from "#core/result.js";

export type {
  ReplyEvent,
  ReplyStream,
  ToolRound,
} from "#core/stream.js";

export {
  ModelProfile,
  make_model,
  default_model_params,
} from "#model/models.js";

export type {
  ModelParams,
} from "#model/models.js";

export {
  MockModel,
} from "#model/mock.js";

export {
  ModelEffortScale,
  ModelThinkingMode,
  ModelCacheTtl,
} from "#core/model.js";

export type {
  Model,
  ModelEffort,
  ModelThinking,
  ModelCaching,
} from "#core/model.js";

export type {
  Endpoint,
} from "#core/types.js";

export type {
  Memory,
} from "#core/memory.js";

export type {
  HistorySource,
  ProjectContextSource,
  ProjectContext,
  DocumentContext,
  ContextCut,
  ContextCuts,
} from "#core/context.js";
