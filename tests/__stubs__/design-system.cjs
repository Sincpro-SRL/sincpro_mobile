/**
 * react-native and the design system of the phone with nobody drawing them: each of their pieces stands on
 * screen holding what it was handed, for a test to read it and to press it.
 *
 *     import { onScreen } from "../__stubs__/design-system.cjs";
 *
 *     onScreen("Form.DirtyActions")[0].onSave();
 */
"use strict";

const React = require("react");
const { createElement, useId, useLayoutEffect } = React;

// The runner of the tests writes JSX as calls to it.
globalThis.React = React;

const mounted = new Map();

/** What is on screen of a piece, in the order it was mounted: what each one was handed. */
const onScreen = (name) =>
  [...mounted.values()].filter((piece) => piece.name === name).map(({ props }) => props);

function pieceOf(name) {
  function Piece({ children, ...props }) {
    const id = useId();
    useLayoutEffect(() => void mounted.set(id, { name, props: { ...props, children } }));
    useLayoutEffect(() => () => void mounted.delete(id), [id]);
    // A list hands its rows to a function of its own: this one draws none.
    return createElement("div", null, typeof children === "function" ? null : children);
  }
  return withPieces(Piece, `${name}.`);
}

/** Anything written after a dot with a capital letter is a piece: `Form.Sections.Root`. */
function withPieces(target, prefix) {
  const pieces = new Map();
  return new Proxy(target, {
    get(own, name) {
      if (typeof name === "symbol" || name in own || !/^[A-Z]/.test(name)) return own[name];
      if (!pieces.has(name)) pieces.set(name, pieceOf(`${prefix}${name}`));
      return pieces.get(name);
    },
  });
}

/** @type {{ onScreen: (name: string) => Record<string, any>[] }} */
module.exports = withPieces(
  { __esModule: true, onScreen, Keyboard: { dismiss: () => undefined } },
  "",
);
