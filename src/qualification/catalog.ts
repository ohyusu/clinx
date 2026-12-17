import { digest } from '../identity.js';

export const roles = [
  'verifier',
  'kernel',
  'newcomer',
  'maintainer',
  'installer',
  'integration',
  'engineering',
  'product',
  'qa',
  'administrator',
  'adopter',
  'data',
  'operations',
  'evaluator',
  'release',
] as const;
export type Role = (typeof roles)[number];
export const modes = [
  'observed',
  'hardware',
  'host',
  'field',
  'simulation',
  'self-report',
] as const;
type Mode = (typeof modes)[number];
interface Requirement {
  id: string;
  family: 'scenario' | 'gate' | 'journey';
  criterion: string;
  roles: Role[];
  evidence: Mode;
}

const scenarios: [string, string, string, string, Mode?][] = [
  [
    'S01',
    'The requested copy renders in its original context',
    'Editing a similarly named inactive resource is detected',
    'Unaffected text and local edits remain unchanged',
  ],
  [
    'S02',
    'Locate a working entry point without a repository hint',
    'Abstain on ambiguous names or absent access',
    'Confirm the active rule instead of relying on an outdated guide',
  ],
  [
    'S03',
    'A new user installs the booking app and can create, reopen and cancel',
    'Concurrent requests for the same slot cannot exceed capacity',
    'An adjacent slot survives restart and another account cannot cancel it',
  ],
  [
    'S04',
    'The selected group survives the request, response and second page',
    'Break each side separately and detect both failures',
    'Unfiltered browsing still returns the authorized rows',
  ],
  [
    'S05',
    'The consumer loads the pinned build and performs the changed operation',
    'Identify an old cache despite a matching dependency declaration',
    'Other supported callers retain their previous behavior',
  ],
  [
    'S06',
    'Reconnect a named physical device and confirm the authoritative result',
    'A retry after backgrounding cannot apply the operation twice',
    'Expired local data and unrelated edits reconcile correctly',
    'hardware',
  ],
  [
    'S07',
    'Verify the restored entitlement in the ledger and at redemption',
    'Duplicate or late notifications through two routes apply once',
    'A new legitimate occurrence still applies in the correct tenant',
  ],
  [
    'S08',
    'The host selects and actually uses the intended multi-file resource',
    'An ambiguous description or unavailable match does not force adoption',
    'An out-of-scope resource remains unused',
    'host',
  ],
  [
    'S09',
    'Two tasks can intentionally use different resource versions',
    'Withdrawal and expired offline permission stop future managed use',
    'Interrupted updates preserve owner changes and added files',
  ],
  [
    'S10',
    'Confirm the decision, claim, actual host turn and its result',
    'Repeated confirmation cannot forward twice or into a different thread',
    'A disconnected host preserves the decision for reconciliation',
    'host',
  ],
  [
    'S11',
    'A different authorized operator resumes work on another device',
    'An old holder cannot overwrite the new state',
    'Unsynced changes remain visible and permissions are not inherited',
  ],
  [
    'S12',
    'Independent worktrees integrate against the selected shared dependency',
    'Detect cross-talk from a reused port, cache or dataset',
    'Separate results remain attributable after integration',
  ],
  [
    'S13',
    'A reviewer reproduces a reported failure on the repaired candidate',
    'An old approval or old observation cannot close new feedback',
    'Unrelated checks retain their original expectations',
  ],
  [
    'S14',
    'A third person tries the independently reviewed change on fresh work',
    'The author cannot provide the independent review',
    'Out-of-scope use is withheld and maintenance costs are recorded',
  ],
  [
    'S15',
    'An authorized recipient can see only the intended result',
    'Withdraw access and check search, attachments and cached views',
    'Unrelated grants stay valid and in-flight effects are accounted for',
  ],
  [
    'S16',
    'Recover the definitive result by the original operation identifier',
    'An interrupted or ambiguous request is never blindly repeated',
    'A replacement holder preserves unresolved effects',
  ],
  [
    'S17',
    'Install outside the checkout and exercise every declared supported entry',
    'A partial distribution or denied destination fails safely',
    'Manual procedures work without the CLI and owner files survive',
  ],
  [
    'S18',
    'Measure recurrence on unseen work with a contemporary comparison',
    'Count refusals, wrong uses, revocations and missing observations',
    'Check adjacent outcomes and include the full cost of maintenance',
    'field',
  ],
];
const gates: [string, string, Role[], Mode?][] = [
  [
    'G01',
    'Repeat concurrent submissions, interrupt persistence and rebuild from receipts',
    ['kernel'],
  ],
  ['G02', 'A first-time user completes a clean first task and a repeat task', ['newcomer']],
  ['G03', 'Test competing resource sources, abstention and refusal', ['maintainer']],
  ['G04', 'Exercise interrupted installation and file preservation', ['installer']],
  [
    'G05',
    'Verify real host authorization, claiming, continuation and disconnected recovery',
    ['integration'],
    'host',
  ],
  [
    'G06',
    'Verify the full web, shared build, physical device and asynchronous paths',
    ['engineering'],
  ],
  [
    'G07',
    'Use withheld inputs, a known failure, adjacent behavior and a different correct solution',
    ['verifier'],
  ],
  [
    'G08',
    'Measure independent decision accuracy, accessibility and retest time',
    ['product', 'qa'],
  ],
  ['G09', 'Test tenant isolation, deletion, revocation and in-flight work', ['administrator']],
  [
    'G10',
    'Inspect net benefit and collateral effects on a team outside the design set',
    ['maintainer', 'adopter'],
    'field',
  ],
  [
    'G11',
    'Audit observation provenance, missing records, cost and instrumentation overhead',
    ['data'],
  ],
  [
    'G12',
    'Run bounded load, interruption, restoration and downstream reconciliation',
    ['operations'],
  ],
  [
    'G13',
    'Review a preregistered comparable field trial with sustained follow-up',
    ['evaluator'],
    'field',
  ],
  [
    'G14',
    'Inspect the exact archive, dependencies, external installation, translations and public contents',
    ['release'],
  ],
];
const journeys: [string, string, Mode?][] = [
  [
    'J01',
    'Start privately, share one result, collect independent feedback and verify that private notes stay local',
  ],
  [
    'J02',
    'Recover a decision after host loss, a dependency change and handoff without replaying the original action',
    'host',
  ],
  [
    'J03',
    'Turn one failure into a reviewed change and measure use, abstention and withdrawal in another project',
    'field',
  ],
  [
    'J04',
    'Distinguish a broken client, the wrong running build and a disputed product expectation',
  ],
  ['J05', 'Resolve an outdated preview link without making an unrelated code change'],
];

export const catalog: Requirement[] = [
  ...scenarios.flatMap(([id, positive, counterexample, neighbor, evidence]) =>
    Object.entries({ positive, counterexample, neighbor }).map(
      ([kind, criterion]): Requirement => ({
        id: id + '.' + kind,
        family: 'scenario',
        criterion,
        roles: ['verifier'],
        evidence: evidence ?? 'observed',
      }),
    ),
  ),
  ...gates.map(
    ([id, criterion, roles, evidence]): Requirement => ({
      id,
      criterion,
      roles,
      family: 'gate',
      evidence: evidence ?? 'observed',
    }),
  ),
  ...journeys.map(
    ([id, criterion, evidence]): Requirement => ({
      id,
      criterion,
      family: 'journey',
      roles: ['verifier'],
      evidence: evidence ?? 'observed',
    }),
  ),
];
export const catalogId = digest(catalog);
