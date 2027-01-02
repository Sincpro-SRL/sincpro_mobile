import assert from "node:assert/strict";
import test from "node:test";

import { numberTyped } from "@sincpro/mobile/ui/records/typed_number";

test("one mark is the decimals', whichever the phone has", () => {
  assert.deepEqual(
    ["105", "105,5", "105.50", "105,", "0,05", "-,5"].map(numberTyped),
    [105, 105.5, 105.5, 105, 0.05, -0.5],
  );
});

test("several group the thousands, and only another one after them is the decimals'", () => {
  assert.deepEqual(
    ["1.150,50", "1,150.50", "1.150.300", "1.150.300,5"].map(numberTyped),
    [1150.5, 1150.5, 1150300, 1150300.5],
  );
});

test("nothing typed yet is no number, and a text that is none changes nothing", () => {
  assert.deepEqual(["", " ", "-", ",", "-."].map(numberTyped), [
    null,
    null,
    null,
    null,
    null,
  ]);
  assert.deepEqual(["12a", "--1", "1e", "1 2"].map(numberTyped), [
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
});
