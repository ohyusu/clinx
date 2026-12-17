import { boundedPath, canonical, readJson, sha256 } from './files.js';
import {
  assertRequirementProposalUnchanged,
  readRequirementProposalSource,
} from './requirement-proposal-archive.js';
import { inspectInvestigationCitations } from './investigation-archive.js';
import { taskHandoff } from './task-handoff.js';
import { taskPath } from './task.js';
import { openWorkspace, resolveFileRef } from './workspace.js';
import {
  validateTask,
  type RequirementCitationState,
  type RequirementDecisionState,
  type RequirementProposal,
} from './schema.js';
import { hostWorkIndex } from './host-work.js';
import { resolveContextPolicy } from './context-policy.js';

export {
  parseRequirementProposal,
  readRequirementProposalSource,
} from './requirement-proposal-archive.js';

export type { RequirementCitationState, RequirementDecisionState } from './schema.js';

/** Bounded metadata for explicit selection, never an inferred latest proposal. */
export async function requirementProposalCandidates(root: string, task: string) {
  const index = await hostWorkIndex(root, task);
  return {
    taskId: task,
    candidates: index.records
      .filter((entry) => entry.kind === 'browser' && entry.purpose === 'requirement')
      .map((entry) => ({ operation: entry.id, createdAt: entry.createdAt, state: entry.state })),
    issues: index.issues,
    truncated: index.truncated,
  };
}

async function definition(root: string, taskId: string) {
  const workspace = await openWorkspace(root),
    original = await readJson(
      await boundedPath(workspace.root, `${taskPath(taskId)}/contract.json`),
    ),
    task = validateTask(original, workspace.config);
  if (task.id !== taskId) throw new Error('Task ID does not match its directory');
  return {
    workspace,
    task,
    configDigest: sha256(canonical(workspace.config)),
    contractDigest: sha256(canonical(original)),
  };
}

async function inspectCitations(
  state: Awaited<ReturnType<typeof definition>>,
  proposal: RequirementProposal,
): Promise<RequirementCitationState[]> {
  // Reuse only the investigation reader's bounded byte/policy checks. These
  // transient rows are never persisted as an investigation or a factual finding.
  const files = await inspectInvestigationCitations(state.workspace, state.task, {
    version: 1,
    kind: 'clinx-investigation',
    taskId: proposal.taskId,
    basisDigest: proposal.basisDigest,
    summary: proposal.summary,
    findings: proposal.citations.flatMap((citation, citationIndex) =>
      citation.kind === 'file'
        ? [
            {
              questionIndex: citationIndex,
              classification: 'follow-up' as const,
              answer: 'Check original citation bytes only.',
              impact: 'This inspection does not establish requirement meaning.',
              citations: [
                {
                  ...(citation.source ? { source: citation.source } : {}),
                  path: citation.path,
                  sha256: citation.sha256,
                },
              ],
            },
          ]
        : [],
    ),
  });
  return proposal.citations.map((citation, citationIndex) => {
    if (citation.kind === 'intake') {
      const intake = state.task.intake?.text;
      return {
        citationIndex,
        citation,
        state:
          intake === undefined
            ? 'unavailable'
            : sha256(intake) === citation.sha256
              ? 'current'
              : 'changed',
        issue:
          intake === undefined
            ? 'The task has no retained original intake text'
            : sha256(intake) === citation.sha256
              ? null
              : 'The original intake text changed since this proposal',
      };
    }
    const checked = files.find((item) => item.questionIndex === citationIndex);
    return {
      citationIndex,
      citation,
      state: checked?.state ?? 'unavailable',
      issue: checked?.issue ?? (checked ? null : 'The citation could not be inspected'),
    };
  });
}

/** Currentness is byte/declaration coherence, not semantic correctness, approval,
 * or proof that a URL in the retained intake has been opened. No writes occur. */
export async function readRequirementProposal(root: string, taskId: string, value: unknown) {
  const archive = await readRequirementProposalSource(root, taskId, value),
    { proposal } = archive;
  let current: 'current' | 'changed' | 'unavailable' = 'current',
    configDigest: string | null = null,
    contractDigest: string | null = null;
  const issues: string[] = [];
  let citations: RequirementCitationState[] = proposal.citations.map((citation, citationIndex) => ({
      citationIndex,
      citation,
      state: 'unavailable',
      issue: 'The current source has not been inspected',
    })),
    decisionReferences: RequirementDecisionState[] = proposal.decisionReferences.map(
      (reference, referenceIndex) => ({
        referenceIndex,
        reference,
        state: 'unavailable',
        issue: 'The current decision declaration has not been inspected',
      }),
    );
  try {
    const before = await definition(root, taskId);
    configDigest = before.configDigest;
    contractDigest = before.contractDigest;
    citations = await inspectCitations(before, proposal);
    decisionReferences = proposal.decisionReferences.map((reference, referenceIndex) => {
      const entries = before.task.decisions.filter((entry) => entry.basis === reference.basis),
        exact = entries.length === 1 && sha256(canonical(entries[0])) === reference.decisionDigest;
      return {
        referenceIndex,
        reference,
        state: exact ? 'current' : entries.length ? 'changed' : 'unavailable',
        issue: exact
          ? null
          : entries.length
            ? 'The exact saved decision changed or its basis is ambiguous'
            : 'No saved decision has this exact basis; question text is not a binding',
      };
    });
    const handoff = await taskHandoff(root, taskId, {
      purpose: 'requirement',
      ...(archive.request.input.requirementInvestigation
        ? { requirementInvestigation: archive.request.input.requirementInvestigation }
        : {}),
      locale: 'en',
    });
    if (handoff.digest !== proposal.basisDigest) {
      current = 'changed';
      issues.push('The task, original materials or engineering context changed since preparation');
    }
    const after = await definition(root, taskId);
    if (
      before.configDigest !== after.configDigest ||
      before.contractDigest !== after.contractDigest
    )
      throw new Error('Task declarations changed during requirement inspection');
    const checkedCitations = await inspectCitations(after, proposal);
    if (canonical(citations) !== canonical(checkedCitations))
      throw new Error('Requirement citation state changed during inspection');
    // A URL-only intake is a locator, even if its bytes exactly match. A code
    // citation cannot stand in for a declared captured requirement document.
    if (before.task.intake && /^https?:\/\/\S+$/i.test(before.task.intake.text.trim())) {
      const policy = await resolveContextPolicy(before.workspace, before.task),
        declared = [...policy.taskContext, ...policy.workspaceContext].filter(
          (reference) => reference.role === 'requirement',
        ),
        originals = new Set(
          await Promise.all(
            declared.map((reference) => resolveFileRef(before.workspace, reference)),
          ),
        ),
        matched: boolean[] = [];
      for (const citation of citations)
        if (citation.state === 'current' && citation.citation.kind === 'file')
          matched.push(originals.has(await resolveFileRef(before.workspace, citation.citation)));
      if (!matched.some(Boolean)) {
        current = 'unavailable';
        issues.push(
          'The intake is only a URL; cite readable declared requirement material. Hashing the URL or code does not establish PRD content',
        );
      }
    }
    if ([...citations, ...decisionReferences].some((item) => item.state === 'unavailable')) {
      current = 'unavailable';
      issues.push('At least one cited original or exact saved decision is unavailable');
    } else if (
      current !== 'unavailable' &&
      [...citations, ...decisionReferences].some((item) => item.state === 'changed')
    ) {
      current = 'changed';
      issues.push('At least one cited original or saved decision changed');
    }
  } catch (error) {
    current = 'unavailable';
    issues.push(String(error).slice(0, 4096));
  }
  await assertRequirementProposalUnchanged(root, taskId, archive);
  return {
    taskId,
    operation: archive.operation,
    proposal,
    rawReply: archive.rawReply,
    origin: archive.origin,
    proposalDigest: archive.proposalDigest,
    current,
    issue: issues.length ? issues.join('\n') : null,
    issues,
    citations,
    decisionReferences,
    configDigest,
    contractDigest,
    originalIntake: {
      meaning: 'retained-user-text-only' as const,
      linkedContent: 'not-established-by-intake-hash' as const,
    },
    executed: false as const,
  };
}
