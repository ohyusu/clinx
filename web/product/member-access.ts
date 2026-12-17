export type MemberAccessRole = 'maintainer' | 'contributor' | 'reviewer' | 'viewer';

export interface MemberAccessIdentity {
  workspace: { id: string; name: string };
  member: { id: string; name: string; role: MemberAccessRole };
}

export interface MemberAccessGuide {
  origin: string;
  entryUrl: string;
  localOnly: boolean;
  roleLabel: string;
  permissions: string;
  reachability: string;
  credentialLifetime: string;
  nextSteps: string;
  copyText: string;
}

const roles: Record<MemberAccessRole, { label: string; permissions: string; nextSteps: string }> = {
  maintainer: {
    label: '管理员',
    permissions:
      '可以管理团队设置、成员、项目与资料，创建和维护需求、安排负责人、提交成果并记录审阅结论。',
    nextSteps: '先查看“项目”和“团队资料”；可以创建新需求、安排负责人，或在待审阅成果中记录结论。',
  },
  contributor: {
    label: '贡献者',
    permissions:
      '可以阅读项目与资料，创建和编辑需求、接手需求、提交成果与反馈，并处理自己负责需求的反馈。',
    nextSteps: '先查看“项目”和“团队资料”；可以创建第一项需求，或在全部需求中接手一项待认领需求。',
  },
  reviewer: {
    label: '审阅者',
    permissions: '可以阅读项目、需求、资料与成果，提供反馈并记录审阅结论。',
    nextSteps: '先查看“项目”和“团队资料”，再打开待审阅成果，阅读交付内容并记录反馈或审阅结论。',
  },
  viewer: {
    label: '只读成员',
    permissions: '可以阅读团队项目、需求、资料与成果；不能创建、修改或提交审阅结论。',
    nextSteps: '先查看“项目”和“团队资料”，再从全部需求中打开相关需求与成果。',
  },
};

/** Joining instructions contain an address and member identity, never a credential or login ticket. */
export function memberAccessGuide(
  origin: string,
  identity: MemberAccessIdentity,
): MemberAccessGuide {
  const url = new URL(origin);
  const localOnly =
    url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\./.test(url.hostname);
  if (
    origin !== origin.trim() ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && localOnly))
  )
    throw new Error('请使用当前团队的完整 HTTPS 地址；本机团队可以使用本机地址。');
  if (!Object.hasOwn(roles, identity.member.role) || !identity.workspace.id || !identity.member.id)
    throw new Error('无法确认这份加入说明对应的团队和成员。');
  const role = roles[identity.member.role];
  const entryUrl = url.origin + '/app';
  const reachability = localOnly
    ? '这是本机地址，只能在运行该团队服务的电脑上打开。其他电脑加入前，需要管理员提供已部署、可访问的团队 HTTPS 地址。'
    : '成员需要能访问这个团队地址。若无法打开，请由管理员检查团队服务与网络。';
  const credentialLifetime =
    '个人登录凭据没有自动到期时间；管理员重置该成员凭据或撤销访问后，旧凭据立即失效。角色调整后，以当前团队权限为准。';
  const copyText = [
    '加入 ' + identity.workspace.name,
    '成员：' + identity.member.name,
    '角色：' + role.label,
    '团队入口：' + entryUrl,
    '',
    reachability,
    '',
    '1. 打开上面的团队入口。',
    '2. 输入管理员单独提供的个人登录凭据，完成登录。请核对团队名称和当前成员身份。',
    '3. ' + role.nextSteps,
    '',
    role.permissions,
    credentialLifetime,
    '',
    '需要在自己的电脑上处理需求时，打开本机 clinx，在“连接与设置”的“团队空间”页面选择“加入已有团队”，填写团队地址和个人登录凭据，再从“团队协作”选择需求并接入本机工程。',
    '团队地址：' + url.origin,
    '这份说明不含登录凭据。请向管理员领取属于自己的凭据，不要使用其他成员的身份。',
  ].join('\n');
  return {
    origin: url.origin,
    entryUrl,
    localOnly,
    roleLabel: role.label,
    permissions: role.permissions,
    reachability,
    credentialLifetime,
    nextSteps: role.nextSteps,
    copyText,
  };
}
