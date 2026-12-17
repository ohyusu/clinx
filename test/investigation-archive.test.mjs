import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { canonical, sha256 } from '../dist/files.js';
import {
  readInvestigationArchive,
  readInvestigationPrevious,
} from '../dist/investigation-archive.js';
import { readInvestigation, prepareInvestigation } from '../dist/investigations.js';
import { taskHandoff, taskHandoffWithInspection } from '../dist/task-handoff.js';
import { investigationFixture, archiveInvestigation } from './investigation-fixtures.mjs';
import { put, json } from './helpers.mjs';

const reference = (archive) => ({
  operation: archive.operation,
  reportDigest: archive.reportDigest,
});

test('previous investigation binds exact input and report, never follows ancestor pointers or scans code in archive reads', async (t) => {
  const s = await investigationFixture(t),
    archived = await archiveInvestigation(s, {
      input: { investigationPrevious: { operation: randomUUID(), reportDigest: 'd'.repeat(64) } },
    }),
    cited = await fs.realpath(join(s.root, s.citation.path)),
    originalOpen = fs.open;
  fs.open = async function (path, ...args) {
    if (String(path) === cited) throw new Error('Archive-only read opened current code');
    return originalOpen.call(this, path, ...args);
  };
  syncBuiltinESMExports();
  let archive;
  try {
    archive = await readInvestigationArchive(s.root, 'change', archived.operation);
    assert.deepEqual(archive.report, s.report);
  } finally {
    fs.open = originalOpen;
    syncBuiltinESMExports();
  }
  const previous = await readInvestigationPrevious(
    s.root,
    'change',
    s.prepared.selection,
    reference(archive),
  );
  assert.equal(previous.reportDigest, archive.reportDigest);
  assert.equal(previous.citations[0].state, 'current');
  assert.equal(Object.hasOwn(previous, 'current'), false);
  const otherInput = await prepareInvestigation(s.root, 'change', { ...s.input, id: randomUUID() });
  await assert.rejects(
    readInvestigationPrevious(s.root, 'change', otherInput.selection, reference(archive)),
    /different original question set/,
  );
  await assert.rejects(
    readInvestigationPrevious(s.root, 'change', s.prepared.selection, {
      ...reference(archive),
      reportDigest: 'f'.repeat(64),
    }),
    /digest does not match/,
  );
  await assert.rejects(
    readInvestigationPrevious(s.root, 'change', s.prepared.selection, {
      ...reference(archive),
      operation: randomUUID(),
    }),
    { code: 'ENOENT' },
  );
  await fs.cp(
    archived.directory,
    join(s.root, '.clinx/browser-host-operations/another', archived.operation),
    { recursive: true },
  );
  await assert.rejects(
    readInvestigationPrevious(s.root, 'another', s.prepared.selection, reference(archive)),
    /request identity mismatch/,
  );
});

test('a completed continuation keeps its previous report in current-context comparison and exposes later source changes', async (t) => {
  const s = await investigationFixture(t),
    first = await archiveInvestigation(s),
    firstArchive = await readInvestigationArchive(s.root, 'change', first.operation),
    previous = reference(firstArchive);
  s.investigation = await taskHandoff(s.root, 'change', {
    purpose: 'investigate',
    investigation: s.prepared.selection,
    investigationPrevious: previous,
  });
  const second = await archiveInvestigation(s, {
    input: { investigationPrevious: previous },
    report: { ...s.report, basisDigest: s.investigation.digest },
  });
  const current = await readInvestigation(s.root, 'change', second.operation);
  assert.equal(current.current, 'current', current.issue);
  await put(join(s.root, s.citation.path), 'Changed original fixture evidence');
  const changed = await readInvestigation(s.root, 'change', second.operation);
  assert.equal(changed.current, 'changed');
  assert.equal(changed.reportDigest, current.reportDigest);
  assert.equal(changed.citations[0].state, 'changed');
  // Losing the exact prior archive is explicit unavailable, never a silent new investigation.
  await fs.rename(first.directory, first.directory + '-removed');
  const unavailable = await readInvestigation(s.root, 'change', second.operation);
  assert.equal(unavailable.current, 'unavailable');
  assert.match(unavailable.issue, /ENOENT/);
});

test('investigation continuation directs actual bounded evidence work using the exact prior report and current citation states', async (t) => {
  for (const content of ['inline', 'locator-only']) {
    const s = await investigationFixture(t),
      report = {
        ...s.report,
        findings: [
          {
            ...s.report.findings[0],
            classification: 'follow-up',
            answer: 'Inspect the original preference producer to resolve the remaining behavior.',
            citations: [
              s.citation,
              { ...s.citation, path: 'src/missing-producer.txt', sha256: 'd'.repeat(64) },
            ],
          },
          ...s.report.findings.slice(1),
        ],
      },
      archived = await archiveInvestigation(s, { report }),
      archive = await readInvestigationArchive(s.root, 'change', archived.operation);
    await put(
      join(s.root, s.citation.path),
      'Current preference evidence changed after the report',
    );
    if (content === 'locator-only') {
      await json(join(s.root, 'clinx/tasks/change/contract.json'), {
        ...s.contract,
        scope: Array.from({ length: 12 }, () => 'Original scope detail. '.repeat(600)),
      });
    }
    const taskPath = join(s.root, 'clinx/tasks/change/contract.json'),
      taskBytes = await fs.readFile(taskPath),
      outputBytes = await fs.readFile(join(archived.directory, 'output.json'));
    for (const locale of ['en', 'zh-CN']) {
      const options = {
          purpose: 'investigate',
          investigation: s.prepared.selection,
          investigationPrevious: reference(archive),
          locale,
        },
        inspected = await taskHandoffWithInspection(s.root, 'change', options),
        handoff = inspected.handoff;
      assert.equal(handoff.content, content);
      const prior =
        handoff.snapshot?.previousInvestigation ??
        [...handoff.markdown.matchAll(/```json\n([\s\S]*?)\n```/g)]
          .map((match) => JSON.parse(match[1]))
          .find((record) => record.operation === archived.operation);
      assert.ok(prior, 'The exact prior evidence remains available even beyond the inline limit');
      assert.deepEqual(prior.selection, reference(archive));
      assert.deepEqual(prior.input, s.prepared.selection);
      assert.deepEqual(prior.report, report);
      assert.deepEqual(
        prior.report.findings.map((finding) => finding.questionIndex),
        [0, 1, 2, 3],
      );
      assert.equal(prior.citations[0].state, 'changed');
      assert.equal(prior.citations[1].state, 'unavailable');
      assert.equal(Object.hasOwn(prior, 'current'), false);
      assert.deepEqual(inspected.previousInvestigation, prior);
      assert.equal(Object.hasOwn(handoff, 'previousInvestigation'), false);
      if (locale === 'en') {
        const publicHandoff = await taskHandoff(s.root, 'change', {
          ...options,
          expectedDigest: handoff.digest,
        });
        assert.deepEqual(
          {
            ...publicHandoff,
            generatedAt: handoff.generatedAt,
            markdown: publicHandoff.markdown.replaceAll(
              publicHandoff.generatedAt,
              handoff.generatedAt,
            ),
          },
          handoff,
          'Returning the retained inspection must not change the public handoff or digest',
        );
      }
      const required =
        locale === 'en'
          ? [
              /exact operation and reportDigest in previousInvestigation/,
              /original questionIndex rather than question wording or archive recency/,
              /Prioritize follow-up, access and conflict findings/,
              /changed citation bytes, and unavailable or missing cited files/,
              /does not make the old answer current or resolved/,
              /Never read an excluded source to repair an old citation/,
              /what this turn actually inspected or queried/,
              /next authoritative source or producer/,
              /existing read capability needed, and a bounded stopping condition/,
              /Restating the prior answer, adding citations or increasing their count is not investigation progress/,
              /existing summary, answer and impact fields/,
              /return every original questionIndex exactly once/,
              /automatically answer business questions, save choices or promote findings to acceptance/,
              /existing read-only platform queries within the current task authority/,
              /Do not implement, deploy, write configuration, invoke business operations, execute verification operations or automatically adopt a target/,
            ]
          : [
              /previousInvestigation 中精确指定的 operation 与 reportDigest/,
              /按原始 questionIndex 对应，不根据问题措辞或归档时间猜测/,
              /优先处理 follow-up、access、conflict、引用字节变化/,
              /不可访问或缺失的引用文件/,
              /不代表旧答案仍是当前事实或问题已解决/,
              /不为修复旧引用读取已排除来源/,
              /本轮实际读取或查询了什么/,
              /下一权威来源或生产方、所需既有读取能力和有界停止条件/,
              /重述旧答案、增加引用或引用数量本身不算调查进展/,
              /现有 summary、answer、impact 字段/,
              /每个原始 questionIndex 恰好返回一次/,
              /不自动回答业务问题、不保存选择、不把发现提升为验收/,
              /当前任务既有授权内的只读平台查询/,
              /禁止实施、部署、配置写入、业务调用、验证操作或自动采用目标/,
            ];
      for (const expected of required) assert.match(handoff.markdown, expected);
      assert.deepEqual(await fs.readFile(taskPath), taskBytes);
      assert.deepEqual(await fs.readFile(join(archived.directory, 'output.json')), outputBytes);
      await assert.rejects(fs.stat(join(s.root, 'unexpected-execution')), { code: 'ENOENT' });
      await assert.rejects(fs.stat(join(s.root, '.clinx/runs')), { code: 'ENOENT' });
    }
  }
});

test('an investigation without an explicit previous selection keeps the original question path despite an existing archive', async (t) => {
  const s = await investigationFixture(t);
  await archiveInvestigation(s);
  for (const locale of ['en', 'zh-CN']) {
    const handoff = await taskHandoff(s.root, 'change', {
      purpose: 'investigate',
      investigation: s.prepared.selection,
      locale,
    });
    assert.equal(handoff.investigationPrevious, undefined);
    assert.equal(handoff.snapshot.previousInvestigation, undefined);
    assert.deepEqual(handoff.snapshot.selectedInvestigation.questions, s.questions);
    assert.doesNotMatch(handoff.markdown, /report\.findings|下一权威来源或生产方/);
    assert.match(handoff.markdown, /"version":1,"kind":"clinx-investigation"/);
    assert.match(
      handoff.markdown,
      locale === 'en'
        ? /Preserve their original questionIndex \(zero based\)/
        : /保留从 0 开始的 questionIndex/,
    );
    assert.match(
      handoff.markdown,
      locale === 'en'
        ? /Do not implement, deploy, change task\/progress records or execute verification or state-changing operational commands/
        : /禁止实施、部署、修改任务或进展、运行验证或改变状态的操作命令/,
    );
    await assert.rejects(fs.stat(join(s.root, 'unexpected-execution')), { code: 'ENOENT' });
  }
  const inspected = await taskHandoffWithInspection(s.root, 'change', {
    purpose: 'investigate',
    investigation: s.prepared.selection,
  });
  assert.equal(inspected.previousInvestigation, undefined);
});

test('previous citation read failures retain one exact cached reason for repeated file uses', async (t) => {
  const s = await investigationFixture(t),
    a = await archiveInvestigation(s),
    archive = await readInvestigationArchive(s.root, 'change', a.operation),
    cited = await fs.realpath(join(s.root, s.citation.path)),
    originalOpen = fs.open;
  let reads = 0;
  fs.open = async function (path, ...args) {
    if (String(path) === cited) {
      reads++;
      throw new Error('Synthetic read capability unavailable');
    }
    return originalOpen.call(this, path, ...args);
  };
  syncBuiltinESMExports();
  try {
    const prior = await readInvestigationPrevious(
      s.root,
      'change',
      s.prepared.selection,
      reference(archive),
    );
    assert.equal(reads, 1);
    assert.equal(prior.citations.length, 3);
    assert.ok(prior.citations.every((citation) => citation.state === 'unavailable'));
    assert.ok(prior.citations.every((citation) => citation.issue === prior.citations[0].issue));
    assert.equal(prior.citations[0].issue, 'Error: Synthetic read capability unavailable');
  } finally {
    fs.open = originalOpen;
    syncBuiltinESMExports();
  }
});

test('previous citation reads share the review byte budget without inheriting the prior applicability claim', async (t) => {
  const s = await investigationFixture(t),
    bytes = Buffer.alloc(5 * 1024 * 1024),
    citations = [];
  for (let i = 0; i < 7; i++) {
    const path = 'prior-citation-' + i + '.bin';
    await fs.writeFile(join(s.root, path), bytes);
    citations.push({ path, sha256: sha256(bytes) });
  }
  const a = await archiveInvestigation(s, {
      report: {
        ...s.report,
        findings: [{ ...s.report.findings[0], citations }, ...s.report.findings.slice(1)],
      },
    }),
    archive = await readInvestigationArchive(s.root, 'change', a.operation),
    previous = await readInvestigationPrevious(
      s.root,
      'change',
      s.prepared.selection,
      reference(archive),
    );
  assert.deepEqual(
    previous.citations.slice(0, 7).map((c) => c.state),
    ['current', 'current', 'current', 'current', 'current', 'current', 'unavailable'],
  );
  assert.match(previous.citations[6].issue, /32 MiB total byte budget/);
  assert.equal(previous.citations[7].state, 'current');
  const reviewed = await readInvestigation(s.root, 'change', a.operation);
  assert.deepEqual(previous.citations, reviewed.citations);
  assert.equal(Object.hasOwn(previous, 'current'), false);
});

test('previous investigation rejects archive or declaration mutation during citation reads', async (t) => {
  for (const mutation of ['result', 'output', 'input', 'task']) {
    const s = await investigationFixture(t),
      a = await archiveInvestigation(s),
      archive = await readInvestigationArchive(s.root, 'change', a.operation),
      cited = await fs.realpath(join(s.root, s.citation.path)),
      originalOpen = fs.open;
    let changed = false;
    fs.open = async function (path, ...args) {
      if (!changed && String(path) === cited) {
        changed = true;
        if (mutation === 'result') {
          const result = JSON.parse(await fs.readFile(join(a.directory, 'result.json'), 'utf8'));
          await json(join(a.directory, 'result.json'), {
            ...result,
            finishedAt: '2026-01-01T00:02:00Z',
          });
        } else if (mutation === 'output') {
          await put(join(a.directory, 'output.json'), '{}');
        } else if (mutation === 'input') {
          const inputPath = join(s.root, archive.input.recordPath),
            input = JSON.parse(await fs.readFile(inputPath, 'utf8'));
          await json(inputPath, { ...input, createdAt: '2026-01-01T00:03:00Z' });
        } else {
          const taskPath = join(s.root, 'clinx/tasks/change/contract.json'),
            task = JSON.parse(await fs.readFile(taskPath, 'utf8'));
          await json(taskPath, { ...task, title: task.title + ' changed during citation check' });
        }
      }
      return originalOpen.call(this, path, ...args);
    };
    syncBuiltinESMExports();
    try {
      await assert.rejects(
        readInvestigationPrevious(s.root, 'change', s.prepared.selection, reference(archive)),
        mutation === 'input'
          ? { message: 'Investigation input changed since selection' }
          : mutation === 'task'
            ? /declarations changed/
            : /archive changed/,
      );
      assert.equal(changed, true);
    } finally {
      fs.open = originalOpen;
      syncBuiltinESMExports();
    }
  }
});

test('intact-reply errors expose the exact archived continuation or output failure', async (t) => {
  const s = await investigationFixture(t);
  for (const filename of ['continuation.md', 'output.json']) {
    const a = await archiveInvestigation(s);
    await put(join(a.directory, filename), 'Changed fixture artifact');
    await assert.rejects(
      readInvestigationArchive(s.root, 'change', a.operation),
      filename === 'continuation.md'
        ? /intact confirmed completed reply:.*Continuation content changed/
        : /intact confirmed completed reply:.*Host output digest mismatch/,
    );
  }
});
