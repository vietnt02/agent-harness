'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { getCase } = require('../docs/decision-checks/cases.cjs');

test('paired briefs differ only in the deciding source and expose no rubric', () => {
  for (const [a, b, name] of [['r2', 'g7', 'fleet.md'], ['t4', 'w6', 'source.md'],
    ['m1', 'e3', 'appendix.md'], ['d9', 'k5', 'live.txt'], ['p3', 'n8', 'manual.md'], ['j2', 's5', 'run.txt']]) {
    const x = getCase(a);
    const y = getCase(b);
    assert.ok(x['request.md']);
    assert.deepEqual(Object.keys(x), Object.keys(y));
    assert.deepEqual(Object.keys(x).filter(k => x[k] !== y[k]), [name]);
    assert.ok(Object.values(x).some(text => text.includes(name)));
    for (const file of Object.keys(x)) assert.match(file, /^[a-z]+\.(md|txt)$/);
  }
  assert.throws(() => getCase(''), /Unknown case/);
});
