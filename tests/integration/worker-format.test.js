import test from 'node:test'
import assert from 'node:assert/strict'
import { assistantResult } from '../../src/worker/index.js'

const result = text => assistantResult({ role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text }] })

test('recover literal newlines within a valid Worker envelope, preserving content and strict kinds', () => {
  const report = '# 白鹭阅览室\n\n交接人：林羽\r\n\t归还架：4 册书，记号："书"；路径字样：\\n'
  const escaped = JSON.stringify(report)
  const raw = escaped.replaceAll(/(?<!\\)\\([nrt])/g, (_, c) => ({ n: '\n', r: '\r', t: '\t' }[c]))
  assert.deepEqual(result(`{"kind":"report","report":${raw}}`), { kind: 'report', report })
  assert.deepEqual(result('```json\n{"kind":"question","text":"谁交接？"}\n```'), { kind: 'question', text: '谁交接？' })
  for (const text of ['{"kind":"report","report":"missing}', '{"kind":"report","report":"a\nc","accepted":true}', '{"kind":"accept","report":"a\nb"}', '{"kind":"report","report":"a\nb"} trailing']) {
    assert.throws(() => result(text), { code: 'worker/invalid-result' })
  }
})
