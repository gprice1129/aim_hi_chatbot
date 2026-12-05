export {
  SetTitleTool,
}
export type {
  RenameChat,
}

import {
  ToolParamType,
  type Tool,
  type ToolInput,
  type ToolOutcome,
  type ToolSchema,
} from "#core/tool.js";
import { require_string } from "#core/tool_input.js";

/*
 * Main Concept
 * -----------------------------------------------------------------------------
 * This file defines how a chat's title is offered to a model as one
 * capability: naming the chat.
 */

/*
 * Application Usage
 * -----------------------------------------------------------------------------
 * The tool knows what a usable name is. Its host knows the chat, and decides
 * whether the assistant may rename it; the tool reports that decision to the
 * model.
 *
 * The description and schema below are what a model reads to decide when and
 * how to name a chat. Rewording them may change model behaviour.
 */

const SET_TITLE = "set_title";

// Long enough to describe a chat, short enough to read in a list of them.
const _MAX_LENGTH = 80;

/*
 * Idea: The host's part: rename the chat as the assistant.
 *
 * Answers false, with nothing renamed, when the chat keeps a name the user
 * gave it.
 */
type RenameChat = (title: string) => Promise<boolean>;

/*
 * Idea: The assistant's say in what one chat is called.
 */
class SetTitleTool implements Tool {
  public readonly name = SET_TITLE;
  public readonly description: string;
  public readonly schema: ToolSchema;

  private _rename: RenameChat;

  constructor(rename: RenameChat) {
    this._rename = rename;
    this.description =
      "Name this chat. The user sees the name above the conversation and in "
      + "their list of chats. Call it once you know what the conversation is "
      + "about, with a few words the user would recognize in a list, and again "
      + "if its subject changes. A name the user chose themselves is kept, and "
      + "this tool tells you so.";
    this.schema = {
      properties: {
        title: {
          type: ToolParamType.String,
          description: `The chat's new name, at most ${_MAX_LENGTH} characters.`,
        },
      },
      required: ["title"],
    };
  }

  /*
   * Idea: Name the chat as the assistant, and say whether the name took.
   *
   * (ToolInput) => ToolOutcome
   * Runs of whitespace in the name become single spaces.
   * Side Effect: renames the chat
   * Public
   */
  public async run(input: ToolInput): Promise<ToolOutcome> {
    const raw = require_string(input, "title");
    if (!raw.ok) return raw;
    const title = raw.value.replace(/\s+/g, " ").trim();
    if (_MAX_LENGTH < title.length) {
      return {
        ok: false,
        error: `'title' must be at most ${_MAX_LENGTH} characters. This one is ${title.length}.`,
      };
    }
    const renamed = await this._rename(title);
    if (!renamed) {
      return { ok: false, error: "The user named this chat themselves. It keeps their name." };
    }
    return { ok: true, value: `Named the chat "${title}".` };
  }
}
