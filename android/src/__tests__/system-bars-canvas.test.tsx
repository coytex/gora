import React from "react";
import renderer, {act} from "react-test-renderer";
import {NativeModules, StyleSheet, Text} from "react-native";

describe("system bars", () => {
  it("the native window behind the status and navigation bars gets the palette bg of the resolved scheme", () => {
    const setCanvasColor = jest.fn();
    (NativeModules as {GoraNative?: unknown}).GoraNative = {setCanvasColor, getConstants: () => ({themePreference: "dark"})};
    jest.isolateModules(() => {
      const theme = require("../theme") as typeof import("../theme");
      expect(theme.isDark).toBe(true);
      expect(setCanvasColor).toHaveBeenCalledWith(theme.palette.bg, true);
    });
    delete (NativeModules as {GoraNative?: unknown}).GoraNative;
  });
});

describe("EnterRow under reduce motion", () => {
  it("a row that arrived later never keeps the accentSoft wash when the flash cannot play", async () => {
    const motion = require("../motion") as typeof import("../motion");
    motion.__setReducedMotion(true);
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {tree = renderer.create(<motion.EnterRow fresh index={0}><Text>row</Text></motion.EnterRow>);});
    const washes = tree.root.findAll(node => {const style = StyleSheet.flatten(node.props.style) as {opacity?: unknown} | undefined; return !!style && typeof style.opacity === "object" && style.opacity !== null && (style.opacity as {__getValue?: () => number}).__getValue?.() === 1 && node.props.pointerEvents === "none";});
    expect(washes).toHaveLength(0);
    motion.__setReducedMotion(false);
    act(() => tree.unmount());
  });
});
