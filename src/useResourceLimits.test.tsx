// @vitest-environment happy-dom

import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useResourceLimits, type ResourceLimitsHandle } from "./useResourceLimits";

const backend = vi.hoisted(() => ({
  save: vi.fn<(limits: unknown) => Promise<null>>(),
  emit: vi.fn<(payload: unknown) => void>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: { limits: unknown }) =>
    command === "save_resource_limits"
      ? backend.save(args?.limits)
      : Promise.resolve({
          limits: { cpuPercent: null, memoryMb: 4096 },
          cpuSupported: true,
          memoryTotal: null,
        }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (_name: string, handler: (event: { payload: unknown }) => void) => {
    backend.emit.mockImplementation((payload) => {
      handler({ payload });
    });
    return Promise.resolve(() => undefined);
  },
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root;
let handle: ResourceLimitsHandle;
const onError = vi.fn();

function Probe({ onHandle }: { onHandle: (current: ResourceLimitsHandle) => void }) {
  const current = useResourceLimits(onError);
  useEffect(() => {
    onHandle(current);
  });
  return null;
}

beforeEach(async () => {
  backend.save.mockReset().mockResolvedValue(null);
  onError.mockReset();
  root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(
      <Probe
        onHandle={(current) => {
          handle = current;
        }}
      />,
    );
    await Promise.resolve();
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
});

it("keeps both of two quick changes and saves them one after the other", async () => {
  let finishFirst = (): void => undefined;
  backend.save.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishFirst = () => {
          resolve(null);
        };
      }),
  );
  await act(async () => {
    handle.save({ cpuPercent: 50 });
    handle.save({ memoryMb: 8192 });
    await Promise.resolve();
  });
  expect(backend.save.mock.calls).toEqual([[{ cpuPercent: 50, memoryMb: 4096 }]]);
  await act(async () => {
    finishFirst();
    await vi.waitFor(() => {
      expect(backend.save).toHaveBeenCalledTimes(2);
    });
  });
  expect(backend.save).toHaveBeenLastCalledWith({ cpuPercent: 50, memoryMb: 8192 });
  expect(handle.view?.limits).toEqual({ cpuPercent: 50, memoryMb: 8192 });
});

it("keeps the old limit when the backend refuses, and later changes still work", async () => {
  backend.save.mockRejectedValueOnce("refused");
  await act(async () => {
    handle.save({ cpuPercent: 50 });
    await vi.waitFor(() => {
      expect(onError).toHaveBeenCalledWith("refused");
    });
  });
  expect(handle.view?.limits.cpuPercent).toBeNull();
  await act(async () => {
    handle.save({ memoryMb: null });
    await vi.waitFor(() => {
      expect(backend.save).toHaveBeenLastCalledWith({ cpuPercent: null, memoryMb: null });
    });
  });
});

it("takes the warning away with the limit", async () => {
  act(() => {
    backend.emit({ over: true, used: 9, limit: 8 });
  });
  await act(async () => {
    handle.save({ memoryMb: null });
    await vi.waitFor(() => {
      expect(backend.save).toHaveBeenCalled();
    });
  });
  expect(handle.warning).toBeNull();
});

it("shows the warning until the memory fell or the person closes it", () => {
  const state = { over: true, used: 9, limit: 8 };
  act(() => {
    backend.emit(state);
  });
  expect(handle.warning).toEqual(state);
  act(() => {
    backend.emit({ ...state, over: false });
  });
  expect(handle.warning).toBeNull();
  act(() => {
    backend.emit(state);
  });
  act(() => {
    handle.dismiss();
  });
  expect(handle.warning).toBeNull();
});
