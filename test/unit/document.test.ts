import { describe, it } from "node:test";
import * as assert from "node:assert/strict";

import { render_document } from "#core/document.js";
import {
  DocumentAuthor,
  SectionStatus,
  empty_document,
  write_section,
  type Document,
  type DocumentTemplate,
} from "common";

const NOW = "2026-11-06T00:00:00.000Z";

const TEMPLATE: DocumentTemplate = {
  id: "irb-test",
  title: "Test Protocol",
  sections: [
    {
      metadata: { id: "aims", title: "Specific aims", required: true },
      guidance: {
        model: "Numbered aims, each one sentence.",
        user: "What the study will find out.",
      },
    },
    {
      metadata: { id: "notes", title: "Reviewer notes", required: false },
      guidance: {
        model: "Your own flags for the submitter.",
        user: "Anything a reviewer should know.",
      },
    },
  ],
};

// A document with `aims` written by the user and `notes` by the assistant.
function written(): Document {
  const by_user = write_section(TEMPLATE, empty_document(TEMPLATE, [DocumentAuthor.USER, DocumentAuthor.ASSISTANT]), {
    section_id: "aims", text: "1. Measure X", status: SectionStatus.COMPLETE,
    author: DocumentAuthor.USER, revision: 0,
  }, NOW);
  assert.ok(by_user.ok);
  const by_assistant = write_section(TEMPLATE, by_user.value, {
    section_id: "notes", text: "Consider exempt category 4.", status: SectionStatus.DRAFT,
    author: DocumentAuthor.ASSISTANT, revision: 1,
  }, NOW);
  assert.ok(by_assistant.ok);
  return by_assistant.value;
}

describe("render_document", () => {
  it("gives every section its guidance, and marks unwritten ones, required ones as such", () => {
    const empty = empty_document(TEMPLATE, [DocumentAuthor.ASSISTANT]);
    assert.equal(render_document(TEMPLATE, empty), [
      "### Specific aims (id: aims, required)\n"
        + "Belongs here: Numbered aims, each one sentence.\n"
        + "Not written yet.",
      "### Reviewer notes (id: notes)\n"
        + "Belongs here: Your own flags for the submitter.\n"
        + "Not written yet.",
    ].join("\n\n"));
  });

  it("gives each written section its status, author, time and text, in template order", () => {
    assert.equal(render_document(TEMPLATE, written()), [
      "### Specific aims (id: aims, required)\n"
        + "Belongs here: Numbered aims, each one sentence.\n"
        + `Status: complete. Last written by the user, directly in the document at ${NOW}.\n\n`
        + "1. Measure X",
      "### Reviewer notes (id: notes)\n"
        + "Belongs here: Your own flags for the submitter.\n"
        + `Status: draft. Last written by you at ${NOW}.\n\n`
        + "Consider exempt category 4.",
    ].join("\n\n"));
  });

  it("shows the section in focus whole, and the others in outline", () => {
    assert.equal(render_document(TEMPLATE, written(), "notes"), [
      "### Specific aims (id: aims, required)\n"
        + `Status: complete. Last written by the user, directly in the document at ${NOW}.`,
      "### Reviewer notes (id: notes)\n"
        + "Belongs here: Your own flags for the submitter.\n"
        + `Status: draft. Last written by you at ${NOW}.\n\n`
        + "Consider exempt category 4.",
    ].join("\n\n"));
  });

  it("outlines an unwritten section as unwritten", () => {
    const empty = empty_document(TEMPLATE, [DocumentAuthor.ASSISTANT]);
    assert.match(
      render_document(TEMPLATE, empty, "notes"),
      /^### Specific aims \(id: aims, required\)\nNot written yet\.\n\n### Reviewer notes/);
  });

  it("leaves out a section the template does not name", () => {
    const trimmed: DocumentTemplate = { ...TEMPLATE, sections: [TEMPLATE.sections[1]] };
    const text = render_document(trimmed, written());
    assert.doesNotMatch(text, /Specific aims/);
    assert.match(text, /^### Reviewer notes/);
  });
});
