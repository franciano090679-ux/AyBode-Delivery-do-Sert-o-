import test from "node:test";
import assert from "node:assert/strict";
import { isAuthorized, createRateLimiter, TRUSTED_SYSTEM_INSTRUCTIONS } from "../security.js";

test("token de acesso exige valor configurado e comparação exata", () => {
  assert.equal(isAuthorized("abc123", "abc123"), true);
  assert.equal(isAuthorized("abc124", "abc123"), false);
  assert.equal(isAuthorized("abc", "abcd"), false);
  assert.equal(isAuthorized("abc", undefined), false);
  assert.equal(isAuthorized(undefined, "abc"), false);
});

test("limita análises por cliente e libera após a janela", () => {
  let clock = 1000;
  const allow = createRateLimiter({ limit: 2, windowMs: 100, maxEntries: 10, now: () => clock });
  assert.equal(allow("ip-a"), true);
  assert.equal(allow("ip-a"), true);
  assert.equal(allow("ip-a"), false);
  clock = 1101;
  assert.equal(allow("ip-a"), true);
});

test("instruções confiáveis orientam a tratar documentos como conteúdo não confiável", () => {
  assert.match(TRUSTED_SYSTEM_INSTRUCTIONS, /conteúdo não confiável/);
  assert.match(TRUSTED_SYSTEM_INSTRUCTIONS, /Não invente fontes/);
});
