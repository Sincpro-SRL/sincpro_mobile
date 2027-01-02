/** What a person is in the middle of typing: a sign, a mark. */
const IS_UNFINISHED = /^-?[.,]?$/;

/**
 * The number a person typed, whichever marks their phone has; `null` while it is none yet, and
 * `undefined` for a text that is no number.
 *
 *     numberTyped("105,5")     ->  105.5
 *     numberTyped("105.5")     ->  105.5        // the pad of some phones has only the point
 *     numberTyped("1.150,50")  ->  1150.5       // pasted, with its thousands apart
 *     numberTyped("1.150.300") ->  1150300
 *
 * Context: one mark is the decimals', whichever it is; several group the thousands, and only another
 * one after them is the decimals'. «1.150» is then one and fifteen: a control shows what was understood
 * when the field is left, so a thousand that became one is seen there and not in a receipt.
 */
export function numberTyped(text: string): number | null | undefined {
  const typed = text.trim();
  if (IS_UNFINISHED.test(typed)) return null;
  const marks: readonly string[] = typed.match(/[.,]/g) ?? [];
  const last = marks.at(-1);
  const hasDecimals = last !== undefined && marks.indexOf(last) === marks.length - 1;
  const decimalsAt = hasDecimals ? typed.lastIndexOf(last) : typed.length;
  const whole = typed.slice(0, decimalsAt).replace(/[.,]/g, "");
  const number = Number(whole + typed.slice(decimalsAt).replace(",", "."));
  return Number.isNaN(number) ? undefined : number;
}
