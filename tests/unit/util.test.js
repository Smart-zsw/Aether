import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeBase64, decodeBase64, looksLikeBase64 } from '../../src/util/base64.js';
import { parseUri, buildQuery } from '../../src/util/uri.js';

test('Base64 与 Node 实现一致（含 UTF-8 与 URL 安全）', () => {
  for (const s of ['', 'f', 'fo', 'foo', '中文🎉', 'a+b/c?d=e']) {
    assert.equal(encodeBase64(s), Buffer.from(s, 'utf8').toString('base64'));
    assert.equal(encodeBase64(s, true), Buffer.from(s, 'utf8').toString('base64url'));
    assert.equal(decodeBase64(Buffer.from(s, 'utf8').toString('base64url')), s);
  }
  assert.equal(decodeBase64('not base64!'), null);
  assert.equal(looksLikeBase64('dHJvamFuOi8vcEBhLmNvbTo0NDM='), true);
  assert.equal(looksLikeBase64('trojan://p@a.example.com:443'), false);
});

test('URI 解析', () => {
  const u = parseUri('vless://id@[2001:db8::1]:443/p?a=1&B=%E4%B8%AD&c=x+y#%E5%90%8D');
  assert.deepEqual([u.scheme, u.user, u.host, u.port, u.path, u.params.a, u.params.b, u.params.c, u.fragment], ['vless', 'id', '2001:db8::1', 443, '/p', '1', '中', 'x+y', '名']);
  assert.equal(parseUri('x://h:1?a=%E4%ZZ').params.a, '%E4%ZZ');
  assert.equal(buildQuery([['a', '1'], ['b', ''], ['c', 'x y']]), '?a=1&c=x%20y');
});
