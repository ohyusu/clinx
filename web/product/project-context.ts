export interface ProjectRepository {
  id: string;
  name: string;
  url: string;
  defaultBranch?: string;
  description?: string;
}
export interface ProjectContext {
  id: string;
  name: string;
  description?: string;
  owner?: string;
  ownerMemberId?: string | null;
  revision: number;
  sourceIds?: string[];
  repositories?: ProjectRepository[];
  workingAgreement?: string;
  acceptanceCriteria?: string[];
}
export interface TeamContext {
  id: string;
  name: string;
  workingAgreement?: string;
  revision?: number;
}

/** A readable snapshot that the person can review before creating a requirement.
 * It carries guidance, never credentials, local paths, or execution authority. */
export function formatProjectContext(
  project?: ProjectContext,
  team?: TeamContext,
  options: { includeAcceptance?: boolean } = {},
): string {
  const sections: string[] = [];
  if (team?.workingAgreement?.trim())
    sections.push('## 团队协作约定 · ' + team.name + '\n' + team.workingAgreement.trim());
  if (!project) return sections.join('\n\n');
  if (project.description?.trim())
    sections.push('## 项目背景 · ' + project.name + '\n' + project.description.trim());
  if (project.repositories?.length)
    sections.push(
      '## 项目仓库\n' +
        project.repositories
          .map(
            (repository) =>
              '- ' +
              repository.name +
              '：' +
              repository.url +
              (repository.defaultBranch ? '（默认分支：' + repository.defaultBranch + '）' : '') +
              (repository.description ? '\n  ' + repository.description : ''),
          )
          .join('\n'),
    );
  if (project.workingAgreement?.trim())
    sections.push('## 项目工作约定\n' + project.workingAgreement.trim());
  if (options.includeAcceptance !== false && project.acceptanceCriteria?.length)
    sections.push(
      '## 项目交付要求\n' +
        project.acceptanceCriteria.map((criterion) => '- ' + criterion).join('\n'),
    );
  return sections.join('\n\n');
}
