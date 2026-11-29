import { z } from 'zod';

// z.coerce.date() alone turns null and booleans into 1970 timestamps, which
// would expire the instance on the first scheduler tick.
const ExpiresAtInputSchema = z.union([z.date(), z.string(), z.number()]);

export const SubmitOptionsSchema = z.object({
  templateName: z.string().min(1),
  documentId: z.string().min(1),
  documentType: z.string().min(1),
  submittedBy: z.string().min(1),
  data: z.record(z.string(), z.unknown()).default({}),
  metadata: z.record(z.string(), z.unknown()).default({}),
  expiresAt: ExpiresAtInputSchema.pipe(z.coerce.date()).optional(),
  deadlineAction: z.enum(['cancel', 'reject']).optional(),
});

export const ApproveOptionsSchema = z.object({
  approverId: z.string().min(1),
  comment: z.string().optional(),
  /**
   * Which open level this decision is for. Only needed inside a parallel group
   * when the approver sits on more than one open branch.
   */
  level: z.number().int().optional(),
});

export const RejectOptionsSchema = z.object({
  approverId: z.string().min(1),
  reason: z.string().min(1),
  returnTo: z.enum(['originator', 'previous']).optional(),
  /** Which open level this decision is for; see {@link ApproveOptionsSchema}. */
  level: z.number().int().optional(),
});

export const DelegateOptionsSchema = z.object({
  fromApprover: z.string().min(1),
  toApprover: z.string().min(1),
  reason: z.string().min(1),
  until: z.coerce.date().optional(),
  /**
   * Which open level to act on. Only needed inside a parallel group, where the
   * approver may hold more than one open branch.
   */
  level: z.number().int().optional(),
});

export const ReassignOptionsSchema = z.object({
  reassignedBy: z.string().min(1),
  fromApprover: z.string().min(1),
  toApprover: z.string().min(1),
  reason: z.string().min(1),
  /** Which open level to act on; see {@link DelegateOptionsSchema}. */
  level: z.number().int().optional(),
});

export const CancelOptionsSchema = z.object({
  cancelledBy: z.string().min(1),
  reason: z.string().min(1),
});

export const EscalateOptionsSchema = z.object({
  escalatedBy: z.string().min(1),
});

export const ResubmitOptionsSchema = z.object({
  resubmittedBy: z.string().min(1),
  reason: z.string().optional(),
  updatedData: z.record(z.string(), z.unknown()).optional(),
});

export const AddCommentOptionsSchema = z.object({
  actorId: z.string().min(1),
  comment: z.string().min(1),
  /** The comment being replied to, forming a thread. */
  parentCommentId: z.string().optional(),
  /** Users named in the comment; they are notified when it is posted. */
  mentions: z.array(z.string().min(1)).optional(),
});

export const OverrideOptionsSchema = z.object({
  overriddenBy: z.string().min(1),
  justification: z.string().min(1),
});

export const RequestInfoOptionsSchema = z.object({
  approverId: z.string().min(1),
  question: z.string().min(1),
  /** Which open level is asking; only needed inside a parallel group. */
  level: z.number().int().optional(),
});

export const ProvideInfoOptionsSchema = z.object({
  respondedBy: z.string().min(1),
  response: z.string().min(1),
});

export const AddAttachmentOptionsSchema = z.object({
  actorId: z.string().min(1),
  name: z.string().min(1),
  /** Where the file lives. A reference — the engine never stores bytes. */
  uri: z.string().min(1),
  contentType: z.string().optional(),
  sizeBytes: z.number().int().nonnegative().optional(),
});

export const RemoveAttachmentOptionsSchema = z.object({
  actorId: z.string().min(1),
  attachmentId: z.string().min(1),
  reason: z.string().optional(),
});

export const TransferApprovalsOptionsSchema = z.object({
  fromApprover: z.string().min(1),
  toApprover: z.string().min(1),
  transferredBy: z.string().min(1),
  reason: z.string().min(1),
  /** Restrict the sweep to one document type. */
  documentType: z.string().optional(),
  /** Report what would move without changing anything. */
  dryRun: z.boolean().default(false),
  /** Safety cap on how many instances one sweep will touch. */
  limit: z.number().int().positive().default(500),
});

export const UpdateDataOptionsSchema = z.object({
  updatedBy: z.string().min(1),
  data: z.record(z.string(), z.unknown()),
  /** Merge into existing data (default) or replace it wholesale. */
  mode: z.enum(['merge', 'replace']).default('merge'),
  reason: z.string().optional(),
  /** Re-evaluate template conditions against the new data (default true). */
  recomputeChain: z.boolean().default(true),
});

/**
 * Input shape: `data` and `metadata` are optional because the schema defaults
 * them. `expiresAt` is re-declared since zod types a coerced date's input as
 * `unknown`, which would let any value through at compile time.
 */
export type SubmitOptions = Omit<z.input<typeof SubmitOptionsSchema>, 'expiresAt'> & {
  expiresAt?: Date | string | number;
};

// Compile-time guard: fails typecheck if the hand-declared `expiresAt` drifts
// from what the schema accepts, in either direction.
type MutuallyAssignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const expiresAtMatchesSchema: MutuallyAssignable<
  NonNullable<SubmitOptions['expiresAt']>,
  z.input<typeof ExpiresAtInputSchema>
> = true;
void expiresAtMatchesSchema;

export type ApproveOptions = z.infer<typeof ApproveOptionsSchema>;
export type RejectOptions = z.infer<typeof RejectOptionsSchema>;
export type DelegateOptions = z.infer<typeof DelegateOptionsSchema>;
export type ReassignOptions = z.infer<typeof ReassignOptionsSchema>;
export type CancelOptions = z.infer<typeof CancelOptionsSchema>;
export type EscalateOptions = z.infer<typeof EscalateOptionsSchema>;
export type ResubmitOptions = z.infer<typeof ResubmitOptionsSchema>;
export type AddCommentOptions = z.infer<typeof AddCommentOptionsSchema>;
export type OverrideOptions = z.infer<typeof OverrideOptionsSchema>;
export type UpdateDataOptions = z.infer<typeof UpdateDataOptionsSchema>;
export type RequestInfoOptions = z.infer<typeof RequestInfoOptionsSchema>;
export type ProvideInfoOptions = z.infer<typeof ProvideInfoOptionsSchema>;
export type AddAttachmentOptions = z.infer<typeof AddAttachmentOptionsSchema>;
export type RemoveAttachmentOptions = z.infer<typeof RemoveAttachmentOptionsSchema>;
export type TransferApprovalsOptions = z.infer<typeof TransferApprovalsOptionsSchema>;
