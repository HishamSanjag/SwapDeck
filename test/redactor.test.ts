import assert from 'node:assert/strict';
import test from 'node:test';
import { redactObject, redactSecrets } from '../src/core/redactor.ts';

test('redactSecrets scrubs Anthropic tokens, API keys, JWTs, and Bearer headers', () => {
  const raw = [
    'token=sk-ant-oat01-ABCDEF1234567890',
    'key=sk-ant-api03-XYZ9876543210',
    'openai=sk-1234567890abcdefghijklmnop',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123',
    '{"refreshToken":"super-secret-refresh","safe":"ok"}',
  ].join('\n');

  const redacted = redactSecrets(raw);
  assert.equal(redacted.includes('ABCDEF1234567890'), false);
  assert.equal(redacted.includes('XYZ9876543210'), false);
  assert.equal(redacted.includes('1234567890abcdefghijklmnop'), false);
  assert.equal(redacted.includes('signature123'), false);
  assert.equal(redacted.includes('super-secret-refresh'), false);
  assert.equal(redacted.includes('"safe":"ok"'), true);
});

test('redactObject scrubs sensitive keys recursively without mutating safe fields', () => {
  const input = {
    email: 'dev@example.com',
    accessToken: 'secret-value',
    nested: { api_key: 'sk-ant-api03-999999', label: 'ok' },
  };
  const out = redactObject(input);
  assert.equal(out.email, 'dev@example.com');
  assert.equal(out.accessToken, '[REDACTED]');
  assert.equal(out.nested.api_key, '[REDACTED]');
  assert.equal(out.nested.label, 'ok');
});
