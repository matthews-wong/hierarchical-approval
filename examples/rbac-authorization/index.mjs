/**
 * RBAC authorization demo — restricts who may approve each request by role.
 * Runs fully in-memory:  node examples/rbac-authorization/index.mjs
 *
 * Scenario: a vendor invoice that requires two sign-offs.
 *   Level 1 — Department Head:  only actors with the "dept_head" role may approve.
 *   Level 2 — Finance Director: only actors with the "finance" role may approve.
 *   An unauthorized attempt is caught and logged; it does not advance the chain.
 *
 * Actors and roles:
 *   alice   → ['dept_head']          can approve level 1
 *   bob     → ['finance']            can approve level 2
 *   eve     → ['employee']           no approval rights — denied
 *   system  → ['dept_head','finance'] can approve either level
 */

import { ApprovalEngine, ApprovalForbiddenError } from '../../dist/index.js';
import { MemoryAdapter } from '../../dist/adapters/MemoryAdapter.js';
import { RbacAuthorizationPolicy } from '../../dist/plugins/resilience/index.js';

/** In a real application this would query a database or identity provider. */
const ACTOR_ROLES = {
  alice:  ['dept_head'],
  bob:    ['finance'],
  eve:    ['employee'],
  system: ['dept_head', 'finance'],
};

const policy = new RbacAuthorizationPolicy({
  rules: {
    submit:  'allow-all',
    approve: { roles: ['dept_head', 'finance'], match: 'any' },
    reject:  { roles: ['dept_head', 'finance'], match: 'any' },
  },
  defaultMode: 'deny',
  roleProvider: (actorId) => ACTOR_ROLES[actorId] ?? [],
});

const engine = new ApprovalEngine({
  adapter: new MemoryAdapter(),
  authorizationPolicy: policy,
  escalationPollIntervalMs: 999_999,
});

engine
  .on('approval:submitted',      (e) => console.log(`[submitted]  ${e.documentId}`))
  .on('approval:approved',       (e) => console.log(`[approved]   ${e.documentId} by ${e.approverId} (level ${e.level}, final=${e.isFinal})`))
  .on('approval:completed',      (e) => console.log(`[completed]  ${e.documentId} ✓ FULLY APPROVED`));

await engine.defineTemplate({
  name: 'Vendor Invoice',
  documentType: 'vendor_invoice',
  levels: [
    {
      level: 1,
      name: 'Department Head',
      approvers: [{ type: 'user', userId: 'alice' }],
      mode: 'any',
    },
    {
      level: 2,
      name: 'Finance Director',
      approvers: [{ type: 'user', userId: 'bob' }],
      mode: 'any',
    },
  ],
});

console.log('──── INV-001: submit then try unauthorized approval ────');
const inv = await engine.submit({
  templateName: 'Vendor Invoice',
  documentId:   'INV-001',
  documentType: 'vendor_invoice',
  submittedBy:  'procurement',
  data:         { amount: 3_200, vendor: 'Office Supplies Ltd' },
});

let deniedActorId;
try {
  await engine.approve(inv.id, { approverId: 'eve' });
} catch (err) {
  if (err instanceof ApprovalForbiddenError) {
    deniedActorId = 'eve';
    console.log(`[denied]     INV-001 — eve is not authorized: ${err.message}`);
  } else {
    throw err;
  }
}

console.log('\n──── INV-001: authorized approvals ────');
await engine.approve(inv.id, { approverId: 'alice', comment: 'Department budget confirmed' });
const final = await engine.approve(inv.id, { approverId: 'bob', comment: 'Payment authorized' });

engine.shutdown();

console.log(`\nFinal status: ${final.status}`);
if (final.status !== 'approved') throw new Error(`expected approved, got ${final.status}`);
if (!deniedActorId) throw new Error('expected an unauthorized attempt to be denied');

export const result = { finalStatus: final.status, deniedActorId };
