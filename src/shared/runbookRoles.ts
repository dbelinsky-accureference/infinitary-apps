import { z } from "zod";

/**
 * The most bytes a role file may hold, by the side whose built-in text it
 * replaces. A file over its limit is refused, never cut.
 */
export const RUNBOOK_ROLE_MAX_BYTES = { firstmate: 16_384, crew: 30_720 } as const;
export type RunbookRoleSide = keyof typeof RUNBOOK_ROLE_MAX_BYTES;

/** The role files a personal runbook declares: one for either side, or both. */
export const runbookRolesSchema = z
  .strictObject({ firstmate: z.string().optional(), crew: z.string().optional() })
  .refine(({ firstmate, crew }) => firstmate !== undefined || crew !== undefined);
export type RunbookRoles = z.infer<typeof runbookRolesSchema>;
