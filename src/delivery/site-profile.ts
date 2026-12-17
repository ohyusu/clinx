import { captureBuild } from '../evidence.js';
import { ensure, digest, Fault } from '../identity.js';
import { changed } from './site-files.js';
import { observeSite } from './site-observe.js';
import { bindings, type Preview } from './plan.js';

// The same URL can point at a different checkout tomorrow. Compare a new
// browser visit with the authorized files and paths, not yesterday's hashes.
export async function checkSelectedSite(
  prior: Preview,
  roots: string[],
  signal: AbortSignal,
  authorize: () => void,
  first: boolean,
  correctionSource?: string,
) {
  const { plan, pinned } = prior;
  const probe = plan.probes[0]!;
  const site = plan.build.preview!;
  const browser = pinned.browser;
  ensure(browser, 'PROFILE', '请核对已授权的浏览器。');
  try {
    const captured = await captureBuild(plan.root, plan.build);
    const files = probe.bindings.map((binding) => {
      const component = plan.build.components.find((part) => part.id === binding.id)!;
      return {
        path: binding.path,
        file: component.artifact,
        hash: captured.components.find((part) => part.id === binding.id)!.artifact,
      };
    });
    ensure(
      files[0] && files[0].path === probe.tests[0]?.path,
      'PROFILE',
      '请核对入口和实际加载文件。',
    );
    if (first && correctionSource) {
      ensure(
        digest(files.map(({ file, path, hash }) => [file, path, hash])) === correctionSource,
        'SITE_CHANGED',
        '接入时出错的页面已变化，请先重新试按并核对当前结果。',
        409,
      );
    }
    const visit = await observeSite(
      {
        site,
        browser: browser.executable,
        roots,
        reviewed: { root: plan.root, files },
        authorize,
        beforeLaunch: () =>
          ensure(
            digest(bindings(browser.scope, plan, prior.work.rev).browser) === digest(browser),
            'STALE',
            '授权的浏览器已变化。',
            409,
          ),
      },
      signal,
    );
    if (first) {
      for (const test of probe.tests) {
        if (test.kind !== 'browser') throw changed();
        // Only inspect the first control here. Replaying a path is a distinct
        // operation explicitly declared for the delivered version.
        if (test.steps.length) {
          const step = test.steps[0]!;
          ensure(
            (step.action === 'button' && visit.buttons.includes(step.name)) ||
              (step.action === 'expand' && visit.disclosures.includes(step.name)),
            'SITE_CHANGED',
            '复验所需的按钮或详情已变化或不再唯一，请重新核对。',
            409,
          );
          continue;
        }
        const assertion = test.assertions[0]!;
        const item = visit.controls.find((c) => c.selector === assertion.selector);
        ensure(
          item && (test.check !== 'web-guard' || item.text === assertion.values[0]),
          'SITE_CHANGED',
          '实际页面的目标位置或保护文字已变化。请重新核对。',
          409,
        );
      }
    }
  } catch (error) {
    if (error instanceof Fault) throw error;
    throw changed();
  }
}
