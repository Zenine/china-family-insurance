import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDates, parseFields, parseGapMatrix } from '../scripts/lib/ledger.mjs';
import { buildDashboardData } from '../scripts/lib/dashboard-data.mjs';

const LIBRARY = fileURLToPath(new URL('./fixtures/mini-library', import.meta.url));
const COVERAGE_VALUES = ['充分', '一般', '不足', '缺资料', '不适用'];
const KINDS = ['寿险', '重疾', '医疗', '意外', '年金'];

test('parseFields 认全角与半角冒号，空值与待补原样保留', () => {
  const fields = parseFields([
    '# 标题',
    '- 保险公司：示例保险甲',
    '- 产品全称: 示例医疗 A',
    '- 保障期限：',
    '- 续保或调整建议：待补',
    '- 覆盖充分 / 一般 / 不足：一般',
    '普通段落：不算字段'
  ].join('\n'));
  assert.equal(fields['保险公司'], '示例保险甲');
  assert.equal(fields['产品全称'], '示例医疗 A');
  assert.equal(fields['保障期限'], '');
  assert.equal(fields['续保或调整建议'], '待补');
  assert.equal(fields['覆盖充分 / 一般 / 不足'], '一般');
  assert.equal('普通段落' in fields, false);
});

test('parseFields 去掉字段名里的 ** 加粗', () => {
  const fields = parseFields('- **客服电话**：95500\n- **年保费：** 300 元\n');
  assert.equal(fields['客服电话'], '95500');
  assert.equal(fields['年保费'], '300 元');
});

test('parseGapMatrix 认不出的档位按缺资料，并记一条警告', () => {
  const warnings = [];
  const rows = parseGapMatrix([
    '| 成员 | 寿险 | 重疾 | 医疗 | 意外 | 年金 |',
    '| --- | --- | --- | --- | --- | --- |',
    '| self | 够了 | 充分 |  | 充分 | 不适用 |'
  ].join('\n'), warnings);
  assert.deepEqual(rows[0], { member: 'self', 寿险: '缺资料', 重疾: '充分', 医疗: '缺资料', 意外: '充分', 年金: '不适用' });
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /self.*寿险.*够了/);
  assert.match(warnings[1], /self.*医疗/);
});

test('parseGapMatrix 取成员代号与五险种档位', () => {
  const rows = parseGapMatrix([
    '| 成员（年龄） | 寿险 | 重疾 | 医疗 | 意外 | 年金/教育金 |',
    '| --- | --- | --- | --- | --- | --- |',
    '| self 本人（47） | **不足** | 核保受限 | 一般（备注） | 充分 | 缺资料 |'
  ].join('\n'));
  assert.deepEqual(rows, [
    { member: 'self', 寿险: '不足', 重疾: '核保受限', 医疗: '一般', 意外: '充分', 年金: '缺资料' }
  ]);
});

test('detail 字段齐全，缺失字段为待补', async () => {
  const { detail } = await buildDashboardData(LIBRARY, { today: '2026-01-02' });
  const self = detail.members.find((m) => m.id === 'self');
  assert.equal(self.name, '本人');
  assert.equal(self.role, '主要收入来源');
  const accident = self.policies.find((p) => p.name === '示例意外 B');
  assert.equal(accident.term, '待补');
  assert.deepEqual(accident.contacts, []);
  assert.equal(accident.note, '待补');
  assert.equal(accident.policyId, '待补');
  assert.equal(accident.status, '充分');
  assert.equal(accident.renewal, '待补');
  assert.equal(accident.sumInsured, '待补');
  const medical = self.policies.find((p) => p.name === '示例医疗 A');
  assert.deepEqual(medical, {
    name: '示例医疗 A',
    company: '示例保险甲',
    type: '医疗',
    code: 'medical-a',
    term: '1 年（可续保）',
    status: '一般',
    premium: '300 元',
    renewal: '2026-01-01 / 2027-01-01',
    sumInsured: '200 万',
    policyId: '末 4 位 0001',
    note: '每年到期前确认续保',
    contacts: [{ label: '客服电话：400-000-0001', href: 'tel:4000000001' }],
    links: [],
    documents: [],
    expiry: '待补',
    grace: '待补',
    claimDeadline: '待补',
    claimDocs: '待补',
    claimChannel: '待补',
    deathBenefit: '待补'
  });
  const spouse = detail.members.find((m) => m.id === 'spouse');
  assert.equal(spouse.note, '待补');
  assert.equal(spouse.policies.length, 2);
});

test('parseDates 按出现顺序取出全部 YYYY-MM-DD，只有年份或文字时为空', () => {
  assert.deepEqual(parseDates('2023-01-15 / 2027-01-15'), ['2023-01-15', '2027-01-15']);
  assert.deepEqual(parseDates('生效 2023-01-15，下次 2027-01-15（年交）'), ['2023-01-15', '2027-01-15']);
  assert.deepEqual(parseDates('2023 年起 / 年交'), []);
  assert.deepEqual(parseDates('年交'), []);
  assert.deepEqual(parseDates(''), []);
  assert.deepEqual(parseDates('2026-13-01 / 2026-02-30'), []);
});

test('新字段解析：到期日、宽限期、理赔与身故保额', async () => {
  const { detail } = await buildDashboardData(LIBRARY, { today: '2026-11-20' });
  const policy = detail.members.find((m) => m.id === 'spouse').policies.find((p) => p.code === 'accident-d');
  assert.equal(policy.expiry, '2027-01-14');
  assert.equal(policy.grace, '30 天');
  assert.equal(policy.claimDeadline, '出险后 10 日内');
  assert.equal(policy.claimDocs, '理赔申请书、身份证明、医疗发票与病历');
  assert.equal(policy.claimChannel, '保险公司官方 App 或客服电话');
  assert.equal(policy.deathBenefit, '50 万元');
});

test('todos 含交费、到期、宽限期止三类，逾期标 overdue，按日期升序', async () => {
  const { detail } = await buildDashboardData(LIBRARY, { today: '2026-11-20' });
  assert.deepEqual(detail.todos, [
    { date: '2026-11-15', kind: '交费', member: '配偶', policy: '示例意外 D', overdue: true },
    { date: '2026-12-15', kind: '宽限期止', member: '配偶', policy: '示例意外 D', overdue: false },
    { date: '2027-01-01', kind: '交费', member: '本人', policy: '示例医疗 A', overdue: false },
    { date: '2027-01-14', kind: '到期', member: '配偶', policy: '示例意外 D', overdue: false }
  ]);
});

test('overview 序列化不含 todo 日期与产品名', async () => {
  const { overview, detail } = await buildDashboardData(LIBRARY, { today: '2026-11-20' });
  const text = JSON.stringify(overview);
  assert.ok(detail.todos.length > 0);
  for (const todo of detail.todos) {
    assert.equal(text.includes(todo.date), false, todo.date);
    assert.equal(text.includes(todo.policy), false, todo.policy);
  }
  assert.equal(text.includes('todos'), false);
});

test('无新字段的库照常构建，新字段为待补', async () => {
  await withPolicy('- 产品全称：P\n- 生效日 / 下次交费日：2025-01-03 / 待补\n', `${MATRIX_HEAD}| self | 充分 | 充分 | 充分 | 充分 | 充分 |\n`, ({ detail, warnings }) => {
    const policy = detail.members[0].policies[0];
    for (const key of ['expiry', 'grace', 'claimDeadline', 'claimDocs', 'claimChannel', 'deathBenefit']) {
      assert.equal(policy[key], '待补', key);
    }
    assert.deepEqual(detail.todos, []);
    assert.deepEqual(warnings, []);
  });
});

test('detail gaps 保留核保受限原档位', async () => {
  const { detail } = await buildDashboardData(LIBRARY, { today: '2026-01-02' });
  const self = detail.members.find((m) => m.id === 'self');
  assert.deepEqual(self.gaps, [
    { kind: '寿险', tier: '不足' },
    { kind: '重疾', tier: '核保受限' },
    { kind: '医疗', tier: '一般' },
    { kind: '意外', tier: '充分' },
    { kind: '年金', tier: '缺资料' }
  ]);
});

test('overview 只含称呼与档位，不出现核保受限、产品名与电话', async () => {
  const { overview, detail } = await buildDashboardData(LIBRARY, { today: '2026-01-02' });
  assert.equal(overview.generatedAt, '2026-01-02');
  const text = JSON.stringify(overview);
  assert.equal(text.includes('核保受限'), false);
  assert.equal(text.includes('见明细'), false);
  for (const member of detail.members) {
    for (const policy of member.policies) {
      for (const value of [policy.name, policy.company, policy.premium]) {
        assert.equal(text.includes(value), false, value);
      }
    }
  }
  assert.equal(/400-000-/.test(text), false);
  for (const member of overview.members) {
    assert.deepEqual(Object.keys(member).sort(), ['coverage', 'id', 'name']);
    assert.deepEqual(Object.keys(member.coverage).sort(), [...KINDS].sort());
    for (const value of Object.values(member.coverage)) assert.ok(COVERAGE_VALUES.includes(value), value);
  }
  assert.equal(overview.members.find((m) => m.id === 'self').coverage['重疾'], '不足');
});

test('policyId 不含超过 4 位的连续数字', async () => {
  const { detail } = await buildDashboardData(LIBRARY, { today: '2026-01-02' });
  for (const member of detail.members) {
    for (const policy of member.policies) assert.equal(/\d{5,}/.test(policy.policyId), false, policy.policyId);
  }
});

test('generatedAt 默认取当天日期', async () => {
  const { overview } = await buildDashboardData(LIBRARY);
  assert.match(overview.generatedAt, /^\d{4}-\d{2}-\d{2}$/);
});

test('成员按约定顺序排列，其余按文件名，模板与无矩阵成员处理', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cfi-order-'));
  try {
    await mkdir(path.join(dir, 'members'));
    for (const id of ['zeta', 'mother', 'aunt', 'son', 'self', 'father', 'daughter', 'spouse', '_template']) {
      await writeFile(path.join(dir, 'members', `${id}.md`), `- 代号 / 称呼：${id === 'aunt' ? '' : id}\n`);
    }
    const { overview, detail } = await buildDashboardData(dir, { today: '2026-01-02' });
    assert.deepEqual(
      overview.members.map((m) => m.id),
      ['self', 'spouse', 'daughter', 'son', 'father', 'mother', 'aunt', 'zeta']
    );
    assert.equal(overview.members.find((m) => m.id === 'aunt').name, 'aunt');
    assert.deepEqual(Object.values(overview.members[0].coverage), Array(5).fill('缺资料'));
    assert.deepEqual(detail.members[0].policies, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('成员备注去掉列表符号，多行合成一行', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cfi-note-'));
  try {
    await mkdir(path.join(dir, 'members'));
    await writeFile(path.join(dir, 'members', 'self.md'), [
      '- 代号 / 称呼：本人',
      '',
      '## 备注',
      '',
      '- 家庭：两人，无子女',
      '* 资料来源：口述',
      '',
      '血压控制满 1 年后重新核保'
    ].join('\n'));
    const { detail } = await buildDashboardData(dir, { today: '2026-01-02' });
    assert.equal(detail.members[0].note, '家庭：两人，无子女；资料来源：口述；血压控制满 1 年后重新核保');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function withPolicy(policyMarkdown, matrix, fn, today = '2026-01-02') {
  const dir = await mkdtemp(path.join(tmpdir(), 'cfi-policy-'));
  try {
    await mkdir(path.join(dir, 'members'));
    await mkdir(path.join(dir, 'policies', 'self'), { recursive: true });
    await mkdir(path.join(dir, 'analysis'));
    await writeFile(path.join(dir, 'members', 'self.md'), '- 代号 / 称呼：本人\n');
    await writeFile(path.join(dir, 'policies', 'self', 'p.md'), policyMarkdown);
    await writeFile(path.join(dir, 'analysis', 'gap_matrix.md'), matrix);
    await fn(await buildDashboardData(dir, { today }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const MATRIX_HEAD = '| 成员 | 寿险 | 重疾 | 医疗 | 意外 | 年金 |\n| --- | --- | --- | --- | --- | --- |\n';

test('多个客服电话时 href 只取第一个号码，显示保留原文', async () => {
  await withPolicy('- 客服电话：400-000-0001 / 95500（转 2）\n', `${MATRIX_HEAD}| self | 充分 | 充分 | 充分 | 充分 | 充分 |\n`, ({ detail, warnings }) => {
    assert.deepEqual(detail.members[0].policies[0].contacts, [
      { label: '客服电话：400-000-0001 / 95500（转 2）', href: 'tel:4000000001' }
    ]);
    assert.deepEqual(warnings, []);
  });
});

for (const [phone, href] of [
  ['400 000 0001', 'tel:4000000001'],
  ['95500、400-820-2288', 'tel:95500'],
  ['95500 转 1', 'tel:95500'],
  ['95500／400-820-2288', 'tel:95500'],
  ['95500；400-820-2288', 'tel:95500'],
  ['95500，400-820-2288', 'tel:95500'],
  ['95500 或 400-820-2288', 'tel:95500'],
  ['+86 571 8888 0000', 'tel:+8657188880000'],
  ['工作日 95500（转 2）', 'tel:95500'],
  ['人工／95500', 'tel:95500']
]) {
  test(`客服电话「${phone}」的 href 为 ${href}，显示保留原文`, async () => {
    await withPolicy(`- 客服电话：${phone}\n`, `${MATRIX_HEAD}| self | 充分 | 充分 | 充分 | 充分 | 充分 |\n`, ({ detail }) => {
      assert.deepEqual(detail.members[0].policies[0].contacts, [{ label: `客服电话：${phone}`, href }]);
    });
  });
}

test('矩阵行对不上成员、档位认不出时给出警告', async () => {
  await withPolicy('- 产品全称：P\n', `${MATRIX_HEAD}| self | 充分 | 很好 | 充分 | 充分 | 充分 |\n| uncle | 充分 | 充分 | 充分 | 充分 | 充分 |\n`, ({ warnings }) => {
    assert.equal(warnings.length, 2);
    assert.match(warnings.join('\n'), /self.*重疾.*很好/);
    assert.match(warnings.join('\n'), /uncle/);
  });
});

const ALL_ADEQUATE = `${MATRIX_HEAD}| self | 充分 | 充分 | 充分 | 充分 | 充分 |\n`;

test('todos 只含逾期与未来 60 天内的日期，today+60 当天算在内', async () => {
  await withPolicy([
    '- 产品全称：P',
    '- 保障到期日：2027-03-02',
    '- 生效日 / 下次交费日：2026-01-19 / 2027-01-19'
  ].join('\n'), ALL_ADEQUATE, ({ detail }) => {
    assert.deepEqual(detail.todos, [{ date: '2027-01-19', kind: '交费', member: '本人', policy: 'P', overdue: false }]);
  }, '2026-11-20');
  await withPolicy('- 产品全称：P\n- 生效日 / 下次交费日：2026-01-20 / 2027-01-20\n', ALL_ADEQUATE, ({ detail }) => {
    assert.deepEqual(detail.todos, []);
  }, '2026-11-20');
});

test('当天到期不算逾期，前一天算逾期；产品全称缺失时 policy 为待补', async () => {
  await withPolicy('- 保障到期日：2026-11-20\n- 生效日 / 下次交费日：2025-11-19 / 2026-11-19\n', ALL_ADEQUATE, ({ detail }) => {
    assert.deepEqual(detail.todos, [
      { date: '2026-11-19', kind: '交费', member: '本人', policy: '待补', overdue: true },
      { date: '2026-11-20', kind: '到期', member: '本人', policy: '待补', overdue: false }
    ]);
  }, '2026-11-20');
});

for (const [grace, expected] of [['60 天', '2027-01-18'], ['30日', '2026-12-19'], ['待补', null], ['按合同', null], ['', null]]) {
  test(`宽限期「${grace}」的宽限期止日为 ${expected ?? '无'}`, async () => {
    await withPolicy(`- 产品全称：P\n- 宽限期：${grace}\n- 生效日 / 下次交费日：2025-11-19 / 2026-11-19\n`, ALL_ADEQUATE, ({ detail }) => {
      const graceTodo = detail.todos.find((todo) => todo.kind === '宽限期止');
      assert.equal(graceTodo?.date ?? null, expected);
    }, '2026-11-20');
  });
}

test('下次交费日缺「/」右侧日期时不出交费与宽限期止待办，并给出警告', async () => {
  await withPolicy('- 产品全称：P\n- 宽限期：60 天\n- 生效日 / 下次交费日：2026-11-25\n', ALL_ADEQUATE, ({ detail, warnings }) => {
    assert.deepEqual(detail.todos, []);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /P.*生效日 \/ 下次交费日.*2026-11-25/);
  }, '2026-11-20');
});

test('生效日待补时仍取「/」右侧的下次交费日', async () => {
  await withPolicy('- 产品全称：P\n- 宽限期：30 天\n- 生效日 / 下次交费日：待补 / 2027-01-15\n', ALL_ADEQUATE, ({ detail, warnings }) => {
    assert.deepEqual(detail.todos, [
      { date: '2027-01-15', kind: '交费', member: '本人', policy: 'P', overdue: false }
    ]);
    assert.deepEqual(warnings, []);
  }, '2026-11-20');
});

for (const renewal of ['待补', '2026-01-15 / 待补', '2026-01-15 / 未识别', '未识别', '2026-01-15 / 不适用（一次交清）', '']) {
  test(`下次交费日「${renewal}」不出待办也不警告`, async () => {
    await withPolicy(`- 产品全称：P\n- 生效日 / 下次交费日：${renewal}\n`, ALL_ADEQUATE, ({ detail, warnings }) => {
      assert.deepEqual(detail.todos, []);
      assert.deepEqual(warnings, []);
    }, '2026-11-20');
  });
}

for (const renewal of ['2026-01-15 / 每年 1 月', '待补 / 每年 1 月']) {
  test(`下次交费日「${renewal}」右侧写了文字但没有日期时给出警告`, async () => {
    await withPolicy(`- 产品全称：P\n- 生效日 / 下次交费日：${renewal}\n`, ALL_ADEQUATE, ({ warnings }) => {
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /每年 1 月/);
    }, '2026-11-20');
  });
}

for (const [grace, expected] of [
  ['每月 5 日扣款后 30 天', '2026-12-19'],
  ['自每年第 1 日起 60 天', '2027-01-18'],
  ['每年 3 日后 60日', '2027-01-18']
]) {
  test(`宽限期「${grace}」取与宽限对应的天数，止日为 ${expected}`, async () => {
    await withPolicy(`- 产品全称：P\n- 宽限期：${grace}\n- 生效日 / 下次交费日：2025-11-19 / 2026-11-19\n`, ALL_ADEQUATE, ({ detail, warnings }) => {
      assert.equal(detail.todos.find((todo) => todo.kind === '宽限期止')?.date, expected);
      assert.deepEqual(warnings, []);
    }, '2026-11-20');
  });
}

test('宽限期有文字但认不出天数时给出警告，待补、未识别与空值不警告', async () => {
  await withPolicy('- 产品全称：P\n- 宽限期：按合同\n- 生效日 / 下次交费日：2025-11-19 / 2026-11-19\n', ALL_ADEQUATE, ({ warnings }) => {
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /P.*宽限期.*按合同/);
  }, '2026-11-20');
  for (const grace of ['待补', '未识别', '待补（推断一次交清）', '']) {
    await withPolicy(`- 产品全称：P\n- 宽限期：${grace}\n- 生效日 / 下次交费日：2025-11-19 / 2026-11-19\n`, ALL_ADEQUATE, ({ warnings }) => {
      assert.deepEqual(warnings, [], grace);
    }, '2026-11-20');
  }
});

for (const grace of ['次月5日前', '至2027年1月31日', '2027年1月31日止']) {
  test(`宽限期「${grace}」是日期不是天数：不算止日并给出警告`, async () => {
    await withPolicy(`- 产品全称：P\n- 宽限期：${grace}\n- 生效日 / 下次交费日：2025-11-19 / 2026-11-19\n`, ALL_ADEQUATE, ({ detail, warnings }) => {
      assert.equal(detail.todos.some((todo) => todo.kind === '宽限期止'), false);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /宽限期/);
    }, '2026-11-20');
  });
}

for (const field of ['生效日/下次交费日', '生效日／下次交费日']) {
  test(`字段名「${field}」与带空格的写法等价`, async () => {
    await withPolicy(`- 产品全称：P\n- ${field}：2025-12-01 / 2026-12-01\n`, ALL_ADEQUATE, ({ detail }) => {
      assert.equal(detail.todos.find((todo) => todo.kind === '交费')?.date, '2026-12-01');
    }, '2026-11-20');
  });
}

test('保障到期日写了内容却不是 YYYY-MM-DD 时警告，有意留空与长期类写法不警告', async () => {
  await withPolicy('- 产品全称：P\n- 保障到期日：2026年12月1日\n', ALL_ADEQUATE, ({ warnings }) => {
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /保障到期日.*2026年12月1日/);
  }, '2026-11-20');
  for (const expiry of ['待补', '未识别', '终身', '长期', '']) {
    await withPolicy(`- 产品全称：P\n- 保障到期日：${expiry}\n`, ALL_ADEQUATE, ({ warnings }) => assert.deepEqual(warnings, [], expiry), '2026-11-20');
  }
});
