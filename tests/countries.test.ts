import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countryOf, isE164, maskNumber, normalizeCountries } from '../src/countries';

test('countryOf tells shared +1 prefixes apart by area code', () => {
  assert.equal(countryOf('+12125550100'), 'US');
  assert.equal(countryOf('+14165550100'), 'CA');
  assert.equal(countryOf('+442079460123'), 'GB');
  assert.equal(countryOf('+38349111222'), 'XK');
});

test('countryOf is null for anything that is not a known E.164 number', () => {
  for (const value of ['+15550100000', '12125550100', '+12125550100x', '+999', '', null, undefined, 42, '+0123456789']) {
    assert.equal(countryOf(value), null, String(value));
  }
});

test('isE164 needs a plus, no leading zero and 7 to 15 digits', () => {
  assert.equal(isE164('+12125550100'), true);
  assert.equal(isE164('+1212555'), true);
  assert.equal(isE164('+121255'), false);
  assert.equal(isE164('+1234567890123456'), false);
  assert.equal(isE164('+0212555010'), false);
  assert.equal(isE164(' +12125550100'), false);
});

test('normalizeCountries upper cases, deduplicates and accepts a list or a comma separated text', () => {
  assert.deepEqual(normalizeCountries(['us', 'CA', 'us']), { ok: true, value: ['US', 'CA'] });
  assert.deepEqual(normalizeCountries('us, gb ,'), { ok: true, value: ['US', 'GB'] });
});

test('null and undefined mean every country, an empty list is refused', () => {
  assert.deepEqual(normalizeCountries(null), { ok: true, value: null });
  assert.deepEqual(normalizeCountries(undefined), { ok: true, value: null });
  assert.equal(normalizeCountries([]).ok, false);
  assert.equal(normalizeCountries(' , ').ok, false);
});

test('normalizeCountries refuses codes that are not countries and values of the wrong type', () => {
  for (const input of [['USA'], ['U'], ['ZZ'], ['1'], [1], 5, { US: true }]) assert.equal(normalizeCountries(input).ok, false, JSON.stringify(input));
});

test('maskNumber keeps the country code and the last four digits', () => {
  assert.equal(maskNumber('+12125550100'), '+1212***0100');
  assert.equal(maskNumber('+442079460123'), '+4420****0123');
  assert.equal(maskNumber('+1234567'), '+12*4567');
  assert.equal(maskNumber('+12345678'), '+123*5678');
  assert.equal(maskNumber('nope'), '');
});
