// The agent's notebook text (src/extension/notebook.ts edits it; Settings → Learning shows it).
import { createStorage } from './storage';

export const NOTEBOOK_MAX = 2_000;
export const notebookStorage = createStorage<string>('nb.memory.notebook', '', { liveUpdate: true });
