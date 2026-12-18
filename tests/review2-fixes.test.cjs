'use strict';
// Behaviours from the second review round: Airflow run through a remote shell or a container, and a Grep glob
// that selects dotenv files.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { airflowTierC } = require(path.resolve(__dirname, '..', 'core', 'hooks', 'tier-c-guard.cjs'));
const { decide } = require(path.resolve(__dirname, '..', 'core', 'hooks', 'secret-guard.cjs'));

test('airflow tier C through ssh and docker exec is caught; text mentioning it is not', () => {
  assert.equal(airflowTierC("ssh prod 'airflow dags pause my_dag'"), 'airflow dags pause');
  assert.equal(airflowTierC('ssh prod "airflow dags trigger my_dag --conf {}"'), 'airflow dags trigger --conf');
  assert.equal(airflowTierC('docker exec af airflow dags pause my_dag'), 'airflow dags pause');
  assert.equal(airflowTierC('echo "airflow dags pause my_dag"'), null);
  assert.equal(airflowTierC("ssh prod 'airflow dags list'"), null);
});

test('Grep content over a dotenv glob is blocked; an unrelated glob passes', () => {
  const grep = (glob) => decide({ tool_name: 'Grep', tool_input: { pattern: '.', path: '/tmp/x', glob, output_mode: 'content' } });
  for (const g of ['.env*', '**/.env*', '*.env.*']) assert.ok(grep(g), `blocks ${g}`);
  assert.ok(!grep('*.js'), 'passes *.js');
  assert.ok(!grep('environment*.md'), 'passes environment*.md');
});
