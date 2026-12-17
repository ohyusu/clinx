import { z } from 'zod';
import { SkillLibrary, skillQuery } from './skills/service.js';
import { skillId, bundledSkills } from './resources.js';
import { ensure, digest } from './identity.js';
import { Id, Hash } from './schema.js';
import type { Workspace } from './task.js';

const Selection = z.strictObject({
  work: Id,
  rev: z.int().positive(),
  refs: z.array(z.string().max(240)).nonempty().max(30),
  approval: Hash.optional(),
});
export async function libraryRequest(
  api: Workspace,
  state: string | undefined,
  action: string,
  input: unknown,
) {
  if (!state || !api.personal) {
    ensure(
      action === 'list',
      'UNAVAILABLE',
      'Personal selections remain on the local workstation',
      403,
    );
    return { items: bundledSkills().map((b) => b.descriptor), personal: false };
  }
  const lib = new SkillLibrary(state);
  try {
    const project = skillId.safeParse(api.project);
    const context = project.success ? { project: project.data } : {};
    if (action === 'list') {
      const list = lib.list();
      return {
        personal: true,
        items: list.items.filter(
          (i) => !i.projects.length || i.projects.includes(context.project ?? ''),
        ),
      };
    }
    if (action === 'search') {
      const query = z.string().trim().min(1).max(2000).parse(input);
      return lib.suggest({ ...context, query });
    }
    const query =
      action === 'current' || action === 'scope'
        ? z.strictObject({ work: Id, rev: z.int().positive() }).parse(input)
        : Selection.parse(input);
    const { work } = await api.result(query.work);
    ensure(query.rev === work.rev, 'STALE', 'Goal changed', 409);
    const task = 'work-' + digest([api.project, work.work, work.rev]);
    const goal = skillQuery(work.goal);
    const scope = { project: api.project, query: goal, permissions: [] };
    if (action === 'scope' || action === 'current') {
      // Only the local inspection view needs observation counts. No raw evidence or
      // host identifiers are needed by either workbench surface.
      return lib.store.transaction(() => {
        try {
          if (action === 'scope') {
            const { available, selected } = lib.selectionStatus(task, scope);
            return {
              task,
              status: {
                available,
                selected: selected.map(({ name, restriction }) => ({ name, restriction })),
              },
            };
          }
          const { available, collecting, selected } = lib.inspect(task, scope);
          return {
            task,
            status: {
              available,
              collecting,
              selected: selected.map(
                ({ observations, hostObservation: _, effect: __, ...descriptor }) => {
                  const count = (kind: string, origin?: string) =>
                    observations.filter((o) => o.kind === kind && (!origin || o.origin === origin))
                      .length;
                  return {
                    ...descriptor,
                    activity: {
                      adapterVisible: count('visible', 'adapter'),
                      adapterRead: count('read', 'adapter'),
                      reportedRead: count('read', 'reported'),
                      reportedVisible: count('visible', 'reported'),
                      used: count('reported-used'),
                      unused: count('reported-unused'),
                      aligned: count('action-aligned'),
                      comparisons: count('comparison'),
                    },
                  };
                },
              ),
            },
          };
        } catch (e) {
          if (!(e instanceof Error && e.message === 'Unknown skill selection')) throw e;
        }
        if (action === 'scope') return { task, status: null };
        const items = lib
          .list(scope)
          .items.filter((i) => !i.projects.length || i.projects.includes(api.project));
        const suggested = lib.suggest({ ...context, query: goal });
        return {
          task,
          status: null,
          items,
          suggestions: suggested.suggestions,
          outcome: suggested.outcome,
        };
      });
    }
    ensure(!work.archived, 'ARCHIVE', 'Reopen the work before selecting skills');
    const choice = Selection.parse(input);
    const selection = { task, ...context, refs: choice.refs, query: goal };
    if (action === 'preview') return lib.preview(selection);
    ensure(action === 'lock' && choice.approval, 'APPROVAL', 'Review the exact selection first');
    return lib.lock(selection, choice.approval);
  } finally {
    lib.close();
  }
}
