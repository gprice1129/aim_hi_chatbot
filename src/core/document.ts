export {
  render_document,
}

import {
  DocumentAuthor,
  type Document,
  type DocumentTemplate,
  type TemplateSection,
} from "common";

/*
 * Main Concept
 * -----------------------------------------------------------------------------
 * This file defines how a document is shown to a model: every section its
 * template names, in order, with what belongs in it, where it stands and who
 * last wrote it. When the user is working on one section, that section is
 * shown whole and the others as an outline.
 */

/*
 * Application Usage
 * -----------------------------------------------------------------------------
 * The rendering is what a model reads to know what to write, what has been
 * written and by whom, so it can speak of the user's sections as the user's.
 * Rewording it may change model behaviour.
 */

/*
 * Idea: The document as text a model reads.
 *
 * (DocumentTemplate, Document, string?) => string
 * Sections the template does not name are left out. `focus` is the id of the
 * section the user is working on: it is shown whole, and every other section
 * without its guidance or its text.
 * Pure
 * Public
 */
function render_document(
    template: DocumentTemplate, document: Document, focus?: string): string {
  return template.sections
    .map((section) => {
      if (undefined !== focus && focus !== section.metadata.id) {
        return _outline_section(section, document);
      }
      return _render_section(section, document);
    })
    .join("\n\n");
}

/*
 * (TemplateSection, Document) => string
 * A section whole: what belongs in it, where it stands, and its text.
 * Pure
 * Private
 */
function _render_section(section: TemplateSection, document: Document): string {
  const { id } = section.metadata;
  const top =
    `${_heading(section)}\n`
    + `Belongs here: ${section.guidance.model}\n`
    + _standing(section, document);
  if (!Object.hasOwn(document.sections, id)) return top;
  return `${top}\n\n${document.sections[id].text}`;
}

/*
 * (TemplateSection, Document) => string
 * A section in outline: that it exists, and where it stands.
 * Pure
 * Private
 */
function _outline_section(section: TemplateSection, document: Document): string {
  return `${_heading(section)}\n${_standing(section, document)}`;
}

/*
 * (TemplateSection) => string
 * Pure
 * Private
 */
function _heading(section: TemplateSection): string {
  const { id, title, required } = section.metadata;
  return `### ${title} (id: ${id}${required ? ", required" : ""})`;
}

/*
 * (TemplateSection, Document) => string
 * Where a section stands and who last wrote it, or that nobody has.
 * Pure
 * Private
 */
function _standing(section: TemplateSection, document: Document): string {
  const { id } = section.metadata;
  if (!Object.hasOwn(document.sections, id)) return "Not written yet.";
  const written = document.sections[id];
  return `Status: ${written.status}. Last written by ${_author(written.written_by)} `
    + `at ${written.written_at}.`;
}

/*
 * (DocumentAuthor) => string
 * Pure
 * Private
 */
function _author(author: DocumentAuthor): string {
  switch (author) {
    case DocumentAuthor.USER: return "the user, directly in the document";
    case DocumentAuthor.ASSISTANT: return "you";
  }
}
