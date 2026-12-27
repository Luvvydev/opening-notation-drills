import React from "react";
import { render } from "@testing-library/react";
import { annotationArrowGeometry, BoardAnnotations, squareCenter } from "./OnlineBoardAnnotations";

test("knight-distance arrows follow the long leg first for every direction and orientation", () => {
  const from = "d4";
  const targets = ["b3", "b5", "c2", "c6", "e2", "e6", "f3", "f5"];
  for (const orientation of ["white", "black"]) {
    const origin = squareCenter(from, orientation);
    for (const to of targets) {
      const tip = squareCenter(to, orientation);
      const { shaft, head } = annotationArrowGeometry(from, to, orientation);
      expect(shaft).toHaveLength(3);
      const [, bend, base] = shaft;
      expect(Math.abs(bend[0] - origin[0]) + Math.abs(bend[1] - origin[1])).toBe(2);
      expect(Math.abs(bend[0] - tip[0]) + Math.abs(bend[1] - tip[1])).toBe(1);
      expect(bend[0] === origin[0] || bend[1] === origin[1]).toBe(true);
      expect(base[0] === tip[0] || base[1] === tip[1]).toBe(true);
      expect(head[0]).toEqual(tip);
    }
  }
});

test("straight and diagonal distances stay straight, regardless of board contents", () => {
  for (const to of ["d6", "f6", "g3", "a4"]) expect(annotationArrowGeometry("d4", to, "white").shaft).toHaveLength(2);
  expect(annotationArrowGeometry("d4", "d4", "white")).toBeNull();
  const ui = render(<BoardAnnotations arrows={["c2b4", "e2e4", "g1f3"]} side="white" />);
  const pointCount = key => ui.container.querySelector('[data-annotation-arrow="' + key + '"] polyline').getAttribute("points").split(" ").length;
  expect(pointCount("c2b4")).toBe(3); // starts at a pawn square
  expect(pointCount("e2e4")).toBe(2);
  expect(pointCount("g1f3")).toBe(3);
});
