// Request schemas of the protocol. Every request is plain JSON, so a later MCP bridge can forward calls unchanged and
// generate its tool definitions from these schemas.
import { z } from 'zod';

const ref = z.string().min(1).max(64).describe('A ref from the latest observation, such as "e12"');

export const RefTargetSchema = z.strictObject({ ref });
export const SemanticTargetSchema = z.strictObject({
  role: z.string().min(1).describe('Accessibility role, such as "button" or "link"'),
  name: z.string().optional().describe('Accessible name; matched exactly after whitespace is collapsed'),
  nth: z.number().int().min(0).optional().describe('Zero-based index among the matches, in document order'),
  within: z
    .string()
    .min(1)
    .max(40)
    .optional()
    .describe('Only match inside this element: a ref, or a role such as dialog'),
});
export const SelectorTargetSchema = z.strictObject({
  selector: z.string().min(1).describe('CSS selector (capability "selector")'),
});
export const PointTargetSchema = z.strictObject({
  x: z.number().describe('CSS pixels of the last screenshot (capability "vision")'),
  y: z.number(),
});
export const TargetSchema = z
  .union([RefTargetSchema, SemanticTargetSchema, SelectorTargetSchema, PointTargetSchema])
  .describe('The element to act on: a ref, or a role and name that must match exactly one element');

export const ExpectationSchema = z
  .strictObject({
    url: z.string().optional().describe('The page URL contains this text'),
    text: z.string().optional().describe('This text is on the page'),
    textGone: z.string().optional().describe('This text is no longer on the page'),
    value: z.string().optional().describe("The target's value equals this"),
    checked: z.boolean().optional().describe('The target is checked (true) or unchecked (false)'),
    gone: z.boolean().optional().describe('The target is no longer in the page'),
  })
  .describe('A postcondition checked after the action settles');

export const ObserveSchema = z.enum(['none', 'diff', 'full']).describe('Page state to return with the result');

const readCommon = {
  tabId: z.number().int().optional().describe("Default: the session's active tab"),
  intent: z
    .string()
    .max(500)
    .optional()
    .describe('Human-readable purpose, shown to the user and kept in the audit log'),
  // Positive: Puppeteer reads a navigation timeout of 0 as no deadline at all.
  timeoutMs: z.number().int().min(1).max(120_000).optional(),
};
const actionCommon = {
  ...readCommon,
  expect: ExpectationSchema.optional(),
  observe: ObserveSchema.optional(),
};

export const SnapshotArgsSchema = z.strictObject({
  ...readCommon,
  scope: ref.optional().describe('Only the subtree of this ref'),
  mode: z
    .enum(['interactive', 'all'])
    .optional()
    .describe('"interactive" prints only actionable elements and their containers'),
  window: z.enum(['viewport', 'near', 'page']).optional().describe('How much of the page to print'),
});

export const FindArgsSchema = z.strictObject({
  ...readCommon,
  role: z.string().optional(),
  name: z.string().optional().describe('Substring of the accessible name, case-insensitive'),
  text: z.string().optional().describe('Substring of the element’s name or value, case-insensitive'),
  within: ref.optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

export const ReadArgsSchema = z.strictObject({
  ...readCommon,
  ref: ref.optional().describe('Only the content of this element'),
  format: z.enum(['markdown', 'text']).default('markdown'),
  maxChars: z.number().int().min(100).max(200_000).optional(),
  offset: z.number().int().min(0).optional().describe('Character offset to continue from'),
});

export const ScreenshotArgsSchema = z.strictObject({
  ...readCommon,
  ref: ref.optional().describe('Only this element'),
  region: z
    .strictObject({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() })
    .optional()
    .describe('Zoom into a box of the last screenshot (its pixels)'),
  fullPage: z.boolean().optional(),
  labels: z.boolean().optional().describe('Draw ref labels over actionable elements'),
});

export const ClickArgsSchema = z.strictObject({
  ...actionCommon,
  target: TargetSchema,
  button: z.enum(['left', 'right', 'middle']).optional(),
  count: z.number().int().min(1).max(3).optional(),
  modifiers: z.array(z.enum(['Alt', 'Control', 'Meta', 'Shift'])).optional(),
});

export const SetArgsSchema = z.strictObject({
  ...actionCommon,
  target: TargetSchema,
  value: z.union([z.string(), z.boolean(), z.array(z.string())]),
  submit: z.boolean().optional().describe('Press Enter after setting the value'),
});

export const FillFormArgsSchema = z.strictObject({
  ...actionCommon,
  fields: z
    .array(z.strictObject({ target: TargetSchema, value: z.union([z.string(), z.boolean(), z.array(z.string())]) }))
    .min(1),
  submit: TargetSchema.optional().describe('Activate this element after every field is set'),
});

export const TypeArgsSchema = z.strictObject({
  ...actionCommon,
  text: z.string(),
  target: TargetSchema.optional(),
  submit: z.boolean().optional(),
});

export const PressArgsSchema = z.strictObject({
  ...actionCommon,
  keys: z.string().min(1).describe('A key or chord, such as "Enter", "Escape" or "Control+A"'),
  target: TargetSchema.optional(),
});

export const HoverArgsSchema = z.strictObject({ ...actionCommon, target: TargetSchema });

export const ScrollArgsSchema = z.strictObject({
  ...actionCommon,
  target: TargetSchema.optional().describe('The container to scroll; default: the page'),
  to: z.union([z.enum(['top', 'bottom']), TargetSchema]).optional(),
  by: z.strictObject({ pages: z.number().optional(), px: z.number().optional() }).optional(),
});

const pointXY = {
  x: z.number().describe('CSS pixels of the viewport (as look and a screenshot at scale 1 give them)'),
  y: z.number(),
};

export const LookArgsSchema = z.strictObject({
  tabId: readCommon.tabId,
  max: z.number().int().min(5).max(200).optional().describe('Most items to list (default 60)'),
  quiet: z.boolean().optional().describe('Leave the coordinate scale of the last screenshot as it is'),
  wait: z
    .number()
    .int()
    .min(0)
    .max(15_000)
    .optional()
    .describe('First wait up to this many ms for the page to change (an answer, a reply, a load), then look'),
});

export const PointArgsSchema = z.strictObject({
  tabId: readCommon.tabId,
  intent: readCommon.intent,
  action: z
    .enum(['click', 'double', 'right', 'move', 'down', 'up', 'drag', 'wheel'])
    .optional()
    .describe('Default click. drag goes from x/y to `to`; wheel scrolls at x/y by dx/dy'),
  ...pointXY,
  to: z.strictObject(pointXY).optional(),
  dx: z.number().optional(),
  dy: z.number().optional(),
  steps: z.number().int().min(1).max(60).optional().describe('Pointer moves along a drag (default 10)'),
});

export const KeyArgsSchema = z.strictObject({
  tabId: readCommon.tabId,
  intent: readCommon.intent,
  text: z.string().max(20_000).optional().describe('Text typed into the focused element, inserted at once'),
  keys: z
    .string()
    .max(200)
    .optional()
    .describe('Keys pressed after the text, space-separated: Enter, Tab, Escape, ArrowDown, Control+A, ArrowRight*3'),
});

export const WaitArgsSchema = z.strictObject({
  ...readCommon,
  observe: ObserveSchema.optional(),
  text: z.string().optional(),
  textGone: z.string().optional(),
  target: TargetSchema.optional(),
  state: z.enum(['visible', 'hidden', 'attached', 'detached', 'enabled']).optional(),
  url: z.string().optional(),
  ms: z.number().int().min(0).max(60_000).optional(),
});

export const NavigateArgsSchema = z.strictObject({
  ...actionCommon,
  url: z.string().optional(),
  action: z.enum(['back', 'forward', 'reload']).optional(),
});

export const TabsArgsSchema = z.strictObject({
  intent: readCommon.intent,
  action: z.enum(['list', 'open', 'select', 'close']),
  url: z.string().optional(),
  tabId: z.number().int().optional(),
});

export const HandleDialogArgsSchema = z.strictObject({
  ...actionCommon,
  accept: z.boolean(),
  promptText: z.string().optional(),
});

/**
 * `upload` (files capability): files into a file input, from local paths (`DOM.setFileInputFiles`) or as bytes
 * (base64), which the probe turns into `File` objects. Exactly one source. Without a target, the input of the pending
 * file chooser.
 */
export const UploadArgsSchema = z.strictObject({
  ...actionCommon,
  target: TargetSchema.optional().describe('The file input; leave out to fill the pending file chooser'),
  paths: z.array(z.string().min(1)).min(1).max(20).optional(),
  attachments: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(255),
        mimeType: z.string().max(255),
        base64: z.string(),
      }),
    )
    .min(1)
    .max(20)
    .optional(),
});

export const AskUserArgsSchema = z.strictObject({
  tabId: readCommon.tabId,
  message: z.string().min(1).max(2000),
  kind: z.enum(['takeover', 'input']),
  timeoutMs: z.number().int().min(1000).max(900_000).optional(),
});

export type Target = z.infer<typeof TargetSchema>;
export type RefTarget = z.infer<typeof RefTargetSchema>;
export type SemanticTarget = z.infer<typeof SemanticTargetSchema>;
export type Expectation = z.infer<typeof ExpectationSchema>;
export type Observe = z.infer<typeof ObserveSchema>;
export type SnapshotArgs = z.infer<typeof SnapshotArgsSchema>;
export type FindArgs = z.infer<typeof FindArgsSchema>;
export type ReadArgs = z.infer<typeof ReadArgsSchema>;
export type ScreenshotArgs = z.infer<typeof ScreenshotArgsSchema>;
export type ClickArgs = z.infer<typeof ClickArgsSchema>;
export type SetArgs = z.infer<typeof SetArgsSchema>;
export type FillFormArgs = z.infer<typeof FillFormArgsSchema>;
export type TypeArgs = z.infer<typeof TypeArgsSchema>;
export type PressArgs = z.infer<typeof PressArgsSchema>;
export type HoverArgs = z.infer<typeof HoverArgsSchema>;
export type ScrollArgs = z.infer<typeof ScrollArgsSchema>;
export type LookArgs = z.infer<typeof LookArgsSchema>;
export type PointArgs = z.infer<typeof PointArgsSchema>;
export type KeyArgs = z.infer<typeof KeyArgsSchema>;
export type WaitArgs = z.infer<typeof WaitArgsSchema>;
export type NavigateArgs = z.infer<typeof NavigateArgsSchema>;
export type TabsArgs = z.infer<typeof TabsArgsSchema>;
export type HandleDialogArgs = z.infer<typeof HandleDialogArgsSchema>;
export type UploadArgs = z.infer<typeof UploadArgsSchema>;
export type AskUserArgs = z.infer<typeof AskUserArgsSchema>;

export function isRefTarget(target: Target): target is RefTarget {
  return 'ref' in target;
}

export function isSemanticTarget(target: Target): target is SemanticTarget {
  return 'role' in target;
}
