import { z } from 'zod';
import { digest, ensure } from '../identity.js';
import { Candidate, Finding, Receipt } from '../schema.js';
import type { Snapshot } from './snapshot.js';

const sectionTables = {
  members: 'cx_members',
  works: 'cx_works',
  receipts: 'cx_log',
  artifacts: 'cx_candidates',
  files: 'cx_files',
  observations: 'cx_observations',
  execution: 'runs',
  delivery: 'requests',
  skills: 'skills',
} as const;
export const auditSections = Object.keys(sectionTables).join('|');

/** Private reconciliation references only. An archived host result is not a live query. */
export function auditPage(image: Snapshot, section: string, offset: number, limit: number) {
  ensure(Object.hasOwn(sectionTables, section), 'INPUT', 'Select an audit section');
  z.int().nonnegative().parse(offset);
  z.int().min(1).max(100).parse(limit);
  const name = sectionTables[section as keyof typeof sectionTables],
    rows = image.tables[name];
  ensure(offset <= rows.length, 'INPUT', 'Offset exceeds section size');
  const items = rows.slice(offset, offset + limit).map((row) => {
    const { project, actor, work, rev } = row;
    switch (name) {
      case 'cx_members':
        return {
          project,
          actor,
          epoch: row.epoch,
          active: row.active === 1 && (!row.expires || Date.now() < Number(row.expires)),
          work: row.limited_work,
          expiresAt: row.expires ? Number(row.expires) : null,
          roles: JSON.parse(String(row.roles)),
        };
      case 'cx_works': {
        const { pending, seq, window, candidate, rev: revision } = JSON.parse(String(row.body));
        return {
          project,
          work,
          rev: revision,
          seq,
          window,
          candidate,
          pending: pending
            ? { operation: pending.id, actor: pending.actor, epoch: pending.epoch, at: pending.at }
            : null,
        };
      }
      case 'cx_log':
        return { project, ...Receipt.parse(JSON.parse(String(row.receipt))) };
      case 'cx_files':
        return { project, work, component: row.component, seq: row.seq };
      case 'cx_candidates': {
        const { configuration, components } = Candidate.parse(JSON.parse(String(row.body)));
        return { project, work, rev, candidate: row.id, configuration, components };
      }
      case 'cx_observations': {
        const { event, reference, candidate, producer } = Finding.parse(
          JSON.parse(String(row.body)),
        );
        return { project, work, rev, candidate, event, reference, producer, epoch: row.epoch };
      }
      case 'runs': {
        const { session, turn, host, updatedAt } = JSON.parse(String(row.record));
        return {
          work,
          id: row.id,
          recorded: row.state,
          held: row.active === 1,
          heartbeat: row.heartbeat,
          host,
          session,
          turn,
          updatedAt,
        };
      }
      case 'requests': {
        const { state, updatedAt, work: target } = JSON.parse(String(row.body));
        return {
          project,
          actor,
          work: target,
          request: row.request,
          recorded: state,
          held: row.active === 1,
          updatedAt,
        };
      }
      case 'skills':
        return { kind: row.kind, idDigest: digest(row.id), contentDigest: digest(row.value) };
    }
  });
  return {
    capturedAt: image.capturedAt,
    section,
    offset,
    items,
    total: rows.length,
    nextOffset: offset + items.length < rows.length ? offset + items.length : null,
  };
}
