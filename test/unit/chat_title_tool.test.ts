import { describe, it } from "node:test";
import * as assert from "node:assert/strict";

import { SetTitleTool } from "#tools/chat_title.js";

// The tool over a host that records each name it is asked to give the chat,
// and takes the name or keeps the user's.
function tool_over_chat(takes_name: boolean) {
  const renames: string[] = [];
  const tool = new SetTitleTool(async (title) => {
    renames.push(title);
    return takes_name;
  });
  return { tool, renames };
}

describe("SetTitleTool", () => {
  it("is named set_title and requires the title", () => {
    const { tool } = tool_over_chat(true);
    assert.equal(tool.name, "set_title");
    assert.deepEqual(tool.schema.required, ["title"]);
  });

  it("renames the chat, the name's whitespace tidied", async () => {
    const { tool, renames } = tool_over_chat(true);
    const outcome = await tool.run({ title: "  Hip   readmissions\n2018-2023 " });
    assert.deepEqual(outcome, { ok: true, value: 'Named the chat "Hip readmissions 2018-2023".' });
    assert.deepEqual(renames, ["Hip readmissions 2018-2023"]);
  });

  it("says so when the chat keeps the user's name", async () => {
    const { tool } = tool_over_chat(false);
    const outcome = await tool.run({ title: "Hip readmissions" });
    assert.deepEqual(outcome, {
      ok: false,
      error: "The user named this chat themselves. It keeps their name.",
    });
  });

  it("refuses a blank name and one too long for a list, renaming nothing", async () => {
    const { tool, renames } = tool_over_chat(true);
    const blank = await tool.run({ title: "   " });
    const long = await tool.run({ title: "x".repeat(81) });
    assert.equal(blank.ok, false);
    assert.deepEqual(long, {
      ok: false,
      error: "'title' must be at most 80 characters. This one is 81.",
    });
    assert.deepEqual(renames, []);
  });
});
