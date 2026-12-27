import assert from "node:assert/strict";
import { test } from "node:test";
import { validateEmail, validatePhone, validatePlate } from "../src/validation.ts";

const value = (result: ReturnType<typeof validatePlate>) => (result.valid ? result.value : null);

test("plate", () => {
  assert.equal(value(validatePlate("12345678")), "12345678");
  assert.equal(value(validatePlate("123-45-678")), "12345678");
  assert.equal(value(validatePlate(" 12 345 67 ")), "1234567");
  for (const bad of ["", "123456", "123456789", "12A45678"]) assert.equal(value(validatePlate(bad)), null, bad);
});

test("phone", () => {
  for (const same of ["0541234567", "054-123-4567", "+972 54 123 4567", "972541234567", "00972541234567", "+9720541234567"]) {
    assert.equal(value(validatePhone(same)), "+972541234567", same);
  }
  assert.equal(value(validatePhone("03-1234567")), "+97231234567");
  for (const bad of ["", "054123456", "05412345678", "1541234567", "call me"]) assert.equal(value(validatePhone(bad)), null, bad);
});

test("email", () => {
  assert.equal(value(validateEmail(" Dana.Levi+car@Example.co.il ")), "dana.levi+car@example.co.il");
  for (const bad of ["", "dana", "dana@", "dana@example", "a@b@c.com", "dana levi@example.com", "dana..levi@example.com", "dana@-x.com"]) {
    assert.equal(value(validateEmail(bad)), null, bad);
  }
});
