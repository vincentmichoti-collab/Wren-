// Stands in for the MCP SDK's Ajv validator, which compiles schemas with `new Function` (not allowed in an extension).
// The client is given its own validator (src/customize/mcp.ts), so this class is never used; it keeps Ajv out of the
// bundle.
export class AjvJsonSchemaValidator {
  getValidator() {
    return (input: unknown) => ({ valid: true as const, data: input, errorMessage: undefined });
  }
}
