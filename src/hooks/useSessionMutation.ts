import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { sessionGeneration, sessionSnapshot, useSessionGeneration } from "./useSession";

type Callbacks<D, V> = {
  onSuccess?: (data: D, vars: V) => unknown;
  onError?: (error: unknown, vars: V) => unknown;
};

// Account writes carry the generation captured when the user submits, not when Query eventually
// invokes mutationFn. Query still owns the mutation state and its lifecycle callbacks.
interface SessionVariables<V> { value: V; generation: number }

export function useSessionMutation<D, V = void>(
  options: { mutationFn: (vars: V) => Promise<D> } & Callbacks<D, V>,
) {
  const queryClient = useQueryClient();
  const renderedGeneration = useSessionGeneration();
  const isCurrent = (vars: SessionVariables<V>) => vars.generation === sessionGeneration(queryClient);
  const mutation = useMutation<D, unknown, SessionVariables<V>>({
    retry: false,
    networkMode: "always",
    mutationFn: (vars) => {
      if (!isCurrent(vars)) throw new Error("Session changed before mutation dispatch");
      return options.mutationFn(vars.value);
    },
    onSuccess: (data, vars) => (isCurrent(vars) ? options.onSuccess?.(data, vars.value) : undefined),
    onError: (error, vars) => (isCurrent(vars) ? options.onError?.(error, vars.value) : undefined),
  });
  const { mutate: dispatch, mutateAsync: dispatchAsync } = mutation;
  const mutate = useCallback((value: V) => {
    if (renderedGeneration === sessionGeneration(queryClient)) dispatch({ value, generation: renderedGeneration });
  }, [dispatch, queryClient, renderedGeneration]);
  const mutateAsync = useCallback((value: V) => {
    if (renderedGeneration !== sessionGeneration(queryClient)) return Promise.reject(new Error("Session changed before mutation dispatch"));
    return dispatchAsync({ value, generation: renderedGeneration });
  }, [dispatchAsync, queryClient, renderedGeneration]);
  // Only expose the caller variables, not the internal session envelope. Keep the pending
  // discriminant so optimistic form state can read its variables without a non-null assertion.
  const obsolete = mutation.variables !== undefined && !isCurrent(mutation.variables);
  const common = { mutate, mutateAsync, reset: mutation.reset, data: obsolete ? undefined : mutation.data, error: obsolete ? null : mutation.error,
    status: obsolete ? "idle" as const : mutation.status, isIdle: obsolete || mutation.isIdle, isSuccess: !obsolete && mutation.isSuccess, isError: !obsolete && mutation.isError };
  return mutation.isPending && !obsolete
    ? { ...common, isPending: true as const, variables: mutation.variables.value }
    : { ...common, isPending: false as const, variables: obsolete ? undefined : mutation.variables?.value };
}

type State = { status: "idle" | "pending" | "success" | "error"; generation: number; error?: unknown };

// For requests that carry a password. The TanStack mutation cache keeps each mutation's variables and
// function for minutes, so these stay out of it: the secret only lives in this call and the input.
export function useSecretSubmit<D, V = void>(
  fn: (vars: V) => Promise<D>,
  callbacks: Callbacks<D, V> = {},
) {
  const queryClient = useQueryClient();
  const renderedGeneration = useSessionGeneration();
  const [state, setState] = useState<State>({ status: "idle", generation: renderedGeneration });
  const pending = useRef<{ generation: number } | null>(null);
  const latest = useRef({ fn, callbacks, generation: renderedGeneration });
  const alive = useRef(true);
  useLayoutEffect(() => {
    latest.current = { fn, callbacks, generation: renderedGeneration };
  });
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const mutate = useCallback((vars: V) => {
    // A disabled form button only takes effect on the next commit; Enter and click can otherwise
    // send two password changes, deletes or one-time-code requests in the same event turn.
    const submitted = latest.current;
    if (renderedGeneration !== submitted.generation || submitted.generation !== sessionGeneration(queryClient) || pending.current?.generation === submitted.generation) return;
    const ticket = { generation: submitted.generation };
    pending.current = ticket;
    const stillCurrent = sessionSnapshot(queryClient);
    setState({ status: "pending", generation: ticket.generation });
    const finish = (next: Omit<State, "generation">, callback: () => void) => {
      if (pending.current === ticket) pending.current = null;
      if (!stillCurrent()) return;
      if (alive.current) setState({ ...next, generation: ticket.generation });
      // Login and deletion can change the session even if their initiating view has gone away.
      // Use the callbacks belonging to the submission, not a later render's inputs.
      callback();
    };
    // Handle a synchronous exception just like an asynchronous transport failure.
    let request: Promise<D>;
    try { request = submitted.fn(vars); }
    catch (error) {
      finish({ status: "error", error }, () => { submitted.callbacks.onError?.(error, vars); });
      return;
    }
    void request.then(
      (data) => finish({ status: "success" }, () => { submitted.callbacks.onSuccess?.(data, vars); }),
      (error: unknown) => finish({ status: "error", error }, () => { submitted.callbacks.onError?.(error, vars); }),
    );
  }, [queryClient, renderedGeneration]);
  const reset = useCallback(() => {
    if (pending.current?.generation !== renderedGeneration) setState({ status: "idle", generation: renderedGeneration });
  }, [renderedGeneration]);
  const current = state.generation === renderedGeneration;

  return {
    mutate,
    reset,
    isPending: current && state.status === "pending",
    isError: current && state.status === "error",
    isSuccess: current && state.status === "success",
    error: current ? state.error : undefined,
  };
}
