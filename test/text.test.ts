import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HIDDEN, ftsQuery, indexText, redact, snippet, splitTerms } from '../src/text.ts';

test('连续中文切成相邻两个字，全角和大小写统一', () => {
  assert.equal(indexText('登录接口').trim(), '登录 录接 接口');
  assert.equal(indexText('ＡＢＣ').trim(), 'abc');
  assert.equal(indexText('改 a').trim(), '改  a');
});

test('搜索词会去重并生成短语查询', () => {
  assert.deepEqual(splitTerms(' 登录  LOGIN login '), ['登录', 'login']);
  assert.equal(ftsQuery(['登录接口', 'auth'], 'AND'), '"登录 录接 接口"* AND "auth"*');
  assert.equal(ftsQuery(['🚀'], 'AND'), '');
  assert.equal(ftsQuery(['a"b'], 'AND'), '"a""b"*');
});

const secrets: [string, string][] = [
  ['OpenAI 格式', 'sk-proj-abcdefghijklmnop1234567890'],
  ['GitHub', 'ghp_abcdefghijklmnopqrstuvwxyz123456'],
  ['Slack', 'xoxb-123456789012-abcdefghijkl'],
  ['AWS', 'AKIAABCDEFGHIJKLMNOP'],
  ['JWT', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefghijklmnop'],
  ['请求头', 'Authorization: Bearer abcdefghijklmnop1234'],
  ['赋值', 'DB_PASSWORD=correct-horse-battery'],
  ['带引号', '"api_key": "abcd1234efgh5678"'],
  ['中文', '密码：hunter2-hunter2'],
  ['助记词', '助记词是 apple banana cherry dog eagle fox grape hat ice jam kite lemon'],
  ['私钥文件', '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----'],
  ['网址里的密码', 'postgres://admin:s3cretpass@localhost/db'],
];
const leaked = /abcdefghijkl|ABCDEFGHIJ|1234efgh|correct-horse|hunter2|banana|MIIEv|s3cretpass/;

for (const [name, value] of secrets) {
  test(`隐藏密钥：${name}`, () => {
    const out = redact(`前面 ${value}\n后面`);
    assert.ok(out.includes(HIDDEN), out);
    assert.doesNotMatch(out, leaked);
    assert.ok(out.startsWith('前面') && out.endsWith('后面'), out);
  });
}

test('普通内容不受影响', () => {
  for (const value of [
    '登录改用 refresh_token，端口 8080',
    'token：改用短期令牌，有效期十五分钟',
    'const apiKey = 1; apiKey: process.env.API_KEY',
    'commit 3f2a9c1d8e7b6a5f4c3d2e1f0a9b8c7d6e5f4a3b',
  ]) {
    assert.equal(redact(value), value);
  }
});

test('摘要截取匹配词附近的内容', () => {
  const body = `${'甲'.repeat(500)}登录${'乙'.repeat(500)}`;
  const out = snippet(body, ['登录']);
  assert.ok(out.includes('登录') && out.length <= 202, out);
});
