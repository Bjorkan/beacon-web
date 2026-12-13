import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useSecretSubmit, useSessionMutation } from "../../src/hooks/useSessionMutation";
import { clearSession } from "../../src/hooks/useSession";

function setup() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  let resolve!: (value: string) => void;
  const fn = vi.fn<(password: string) => Promise<string>>().mockImplementation(() => new Promise<string>(r => { resolve = r; }));
  const success = vi.fn();
  const failure = vi.fn();
  const hook = renderHook(() => useSecretSubmit(fn, { onSuccess: success, onError: failure }), { wrapper });
  return { client, fn, success, failure, ...hook, resolve: (value: string) => resolve(value) };
}

describe("session mutation dispatch", () => {
  it("rejects a stale render's submission even if invoked after the identity changed", async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const send = vi.fn(async () => "done");
    const { result } = renderHook(() => useSessionMutation({ mutationFn: send }), { wrapper });
    const stale = result.current.mutateAsync;
    await act(async () => {
      clearSession(client);
      await expect(stale()).rejects.toThrow("Session changed before mutation dispatch");
    });
    expect(send).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.mutateAsync).not.toBe(stale));
    await act(async () => { await result.current.mutateAsync(); });
    expect(send).toHaveBeenCalledOnce();
  });

  it("does not send a mutation queued just before a session transition", async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const send = vi.fn(async () => "done");
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const { result } = renderHook(() => useSessionMutation({ mutationFn: send, onSuccess, onError }), { wrapper });
    await act(async () => {
      const completion = result.current.mutateAsync();
      clearSession(client);
      await expect(completion).rejects.toThrow("Session changed before mutation dispatch");
    });
    expect(send).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("secret submission lifecycle", () => {
  it("does not submit twice before React commits, and stores neither input nor result in Query", async () => {
    const { client, fn, result, resolve, success } = setup();
    act(() => {
      result.current.mutate("password");
      result.current.mutate("duplicate");
      result.current.reset();
    });
    expect(fn).toHaveBeenCalledExactlyOnceWith("password");
    expect(result.current.isPending).toBe(true);
    await act(async () => { resolve("secret-result"); });
    expect(result.current.isSuccess).toBe(true);
    expect(success).toHaveBeenCalledExactlyOnceWith("secret-result", "password");
    expect(client.getMutationCache().getAll()).toEqual([]);
  });

  it("does not publish an old success into the new session", async () => {
    const { client, result, resolve, success, failure } = setup();
    act(() => { result.current.mutate("password"); clearSession(client); });
    await act(async () => { resolve("secret-result"); });
    expect(result.current.isPending).toBe(false);
    expect(result.current.isSuccess).toBe(false);
    expect(result.current.isError).toBe(false);
    expect(success).not.toHaveBeenCalled();
    expect(failure).not.toHaveBeenCalled();
  });
});
