import { z } from 'zod';

/** The argument schemas the tools share (docs/adr/0023-mcp-server.md): ids, locales, days, page sizes. */

export const id = z
  .string()
  .regex(
    /^[A-Za-z0-9._:-]{1,100}$/,
    'An id: letters, digits, dot, underscore, colon or dash, at most 100.',
  )
  .describe('An id returned by another tool.');
// Short on purpose: it is in the catalog of every tool that takes an app, and the catalog is a budget (docs/api/mcp.md).
export const appId = id.describe('App id (list_apps).');
export const locale = z
  .string()
  .regex(/^[A-Za-z]{2,3}([_-][A-Za-z0-9]{2,8}){0,2}$/, 'A language tag such as en-US.')
  .describe('A language tag such as en-US.');
export const limitOf = (max: number, fallback: number) =>
  z
    .number()
    .int()
    .min(1)
    .max(max)
    .optional()
    .describe(`How many to return, 1 to ${max} (default ${fallback}).`);
export const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'A date as YYYY-MM-DD.')
  .describe('A date as YYYY-MM-DD.');
export const strict = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict();
