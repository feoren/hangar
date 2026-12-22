// @vitest-environment happy-dom
import { act, lazy, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { withTexts } from "./windowStart";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
});

it("shows nothing until the texts are loaded, even when the view is there first", async () => {
  let textsLoaded: () => void = () => undefined;
  const texts = new Promise<void>((resolve) => {
    textsLoaded = resolve;
  });
  let renders = 0;
  const View = () => {
    renders += 1;
    return <p>Abbrechen</p>;
  };
  const Window = lazy(() => withTexts(texts, Promise.resolve({ View }), (module) => module.View));

  await act(async () => {
    root.render(
      <Suspense fallback={null}>
        <Window />
      </Suspense>,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(host.innerHTML).toBe("");
  expect(renders).toBe(0);

  await act(async () => {
    textsLoaded();
    await texts;
  });
  expect(host.textContent).toBe("Abbrechen");
});
