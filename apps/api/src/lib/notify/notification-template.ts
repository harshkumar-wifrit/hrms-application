// The renderer moved to `@hrms/shared` (spec 45) so the template editor's live preview runs the very same function the
// server uses to render a notice and an email. Re-exported here so every existing import keeps working.
export {
  disallowedVariables,
  renderTemplate,
  toSingleLine,
  unbalancedSections,
  variablesUsedBy,
  type TemplateData,
  type TemplateValue,
} from "@hrms/shared";
