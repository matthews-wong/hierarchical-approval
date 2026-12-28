/**
 * Composite authorization demo — AND-mode combination of two RBAC policies.
 * Runs fully in-memory:  node examples/composite-authorization/index.mjs
 *
 * Scenario: a capital expenditure request requiring a two-part role check at
 * every step.  An actor may only approve if they hold BOTH:
 *   • the 'dept_head' role  (line-manager sign-off), AND
 *   • the 'budget_owner' role  (budget authority for the cost centre).
 *
 * Actors and roles:
 *   alice   → ['dept_head']                  only dept_head — denied (missing budget_owner)
 *   carol   → ['dept_head', 'budget_owner']  holds both      — allowed
 *   system  → ['dept_head', 'budget_owner']  holds both      — allowed
 */

import { ApprovalEngine, ApprovalForbiddenError } from '../../dist/index.js';
import { MemoryAdapter } from '../../dist/adapters/MemoryAdapter.js';
import {
  CompositeAuthorizationPolicy,
  RbacAuthorizationPolicy,
} from '../../dist/plugins/resilience/index.js';

const ACTOR_ROLES = {
  alice:  ['dept_head'],
  carol:  ['dept_head', 'budget_owner'],
  system: ['dept_head', 'budget_owner'],
};

const roleProvider = (actorId) => ACTOR_ROLES[actorId] ?? [];

/** Requires the dept_head role for approve / reject. */
const deptHeadPolicy = new RbacAuthorizationPolicy({
  rules: {
    submit:  'allow-all',
    approve: { roles: ['dept_head'], match: 'all' },
    reject:  { roles: ['dept_head'], match: 'all' },
  },
  defaultMode: 'deny',
  roleProvider,
});

/** Requires the budget_owner role for approve / reject. */
const budgetOwnerPolicy = new RbacAuthorizationPolicy({
  rules: {
    submit:  'allow-all',
    approve: { roles: ['budget_owner'], match: 'all' },
    reject:  { roles: ['budget_owner'], match: 'all' },
  },
  defaultMode: 'deny',
  roleProvider,
});

/** AND combination: both policies must allow; first denial short-circuits. */
const compositePolicy = new CompositeAuthorizationPolicy({
  mode: 'and',
  policies: [deptHeadPolicy, budgetOwnerPolicy],
});

const engine = new ApprovalEngine({
  adapter: new MemoryAdapter(),
  authorizationPolicy: compositePolicy,
  escalationPollIntervalMs: 999_999,
});

engine
  .on('approval:submitted',  (e) => console.log(`[submitted]  ${e.documentId}`))
  .on('approval:approved',   (e) => console.log(`[approved]   ${e.documentId} by ${e.approverId} (level ${e.level})`))
  .on('approval:completed',  (e) => console.log(`[completed]  ${e.documentId} ✓ FULLY APPROVED`));

await engine.defineTemplate({
  name: 'CapEx Request',
  documentType: 'capex_request',
  levels: [
    {
      level: 1,
      name: 'Cost Centre Approval',
      approvers: [{ type: 'user', userId: 'carol' }],
      mode: 'any',
    },
  ],
});

console.log('──── CAPEX-001: attempt by actor missing budget_owner ────');
const req = await engine.submit({
  templateName: 'CapEx Request',
  documentId:   'CAPEX-001',
  documentType: 'capex_request',
  submittedBy:  'procurement',
  data:         { amount: 15_000, description: 'Server upgrade' },
});

let deniedActorId;
try {
  await engine.approve(req.id, { approverId: 'alice' });
} catch (err) {
  if (err instanceof ApprovalForbiddenError) {
    deniedActorId = 'alice';
    console.log(`[denied]     CAPEX-001 — alice is not authorized: ${err.message}`);
  } else {
    throw err;
  }
}

console.log('\n──── CAPEX-001: authorized approval by actor with both roles ────');
const final = await engine.approve(req.id, { approverId: 'carol', comment: 'Budget confirmed' });

engine.shutdown();

console.log(`\nFinal status: ${final.status}`);
if (final.status !== 'approved') throw new Error(`expected approved, got ${final.status}`);
if (deniedActorId !== 'alice') throw new Error('expected alice to be denied');

export const result = { finalStatus: final.status, deniedActorId };
