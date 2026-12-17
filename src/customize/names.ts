// Tool names Customize adds to a run, kept apart from the code that runs them so the agent can classify a call
// without loading connectors.

export const USE_SKILL = 'use_skill';
export const READ_SKILL_FILE = 'read_skill_file';
/** With many connector tools, the run gets these two instead of every tool (src/customize/run.ts). */
export const CONNECTOR_FIND = 'connector_find';
export const CONNECTOR_CALL = 'connector_call';

/** Connector tools are named `<connector>__<tool>`; no built-in tool has a double underscore. */
export function isConnectorTool(name: string): boolean {
  return name.includes('__');
}

/** The kind of a Customize tool for the loop's execution policy, or null for any other tool. */
export function kindOfCustomizeTool(name: string): 'read' | 'state' | null {
  if (name === USE_SKILL || name === READ_SKILL_FILE || name === CONNECTOR_FIND) return 'read';
  if (name === CONNECTOR_CALL) return 'state';
  return isConnectorTool(name) ? 'state' : null;
}
