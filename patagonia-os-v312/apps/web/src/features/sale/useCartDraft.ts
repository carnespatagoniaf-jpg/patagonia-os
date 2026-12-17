import { useLayoutEffect, useRef, useState, type SetStateAction } from "react";
import { emptyCartDraft, readCartDraft, writeCartDraft, type CartDraft } from "./cart-draft";

function loadDraft(key: string | null): CartDraft {
  try { return key ? readCartDraft(key, window.sessionStorage) : emptyCartDraft(); }
  catch { return emptyCartDraft(); }
}

function saveDraft(key: string | null, draft: CartDraft | null) {
  try { if (key) writeCartDraft(key, window.sessionStorage, draft); }
  catch { /* sessionStorage puede no estar disponible. */ }
}

export function useCartDraft(key: string | null, excluded: boolean) {
  const [state, setState] = useState(() => ({ key, draft: loadDraft(key) }));
  // Si cambia el turno o la caja, no se guarda ni se muestra el carrito del ámbito anterior.
  const draft = state.key === key ? state.draft : loadDraft(key);
  if (state.key !== key) setState({ key, draft });

  const paused = useRef<{ key: string | null } | null>(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, [key]);
  useLayoutEffect(() => {
    if (excluded) saveDraft(key, null);
    else if (!paused.current || paused.current.key !== key) saveDraft(key, draft);
  }, [key, draft, excluded]);

  function setField<K extends keyof CartDraft>(field: K, next: SetStateAction<CartDraft[K]>) {
    setState((current) => {
      if (current.key !== key) return current;
      const value = typeof next === "function" ? (next as (previous: CartDraft[K]) => CartDraft[K])(current.draft[field]) : next;
      return Object.is(value, current.draft[field]) ? current : { key, draft: { ...current.draft, [field]: value } };
    });
  }

  function suspend() {
    paused.current = { key };
    saveDraft(key, null);
  }

  function resume() {
    if (!mounted.current || paused.current?.key !== key) return;
    paused.current = null;
    if (!excluded) saveDraft(key, draft);
  }

  function clear() {
    saveDraft(key, null);
    paused.current = null;
    setState((current) => current.key === key ? { key, draft: emptyCartDraft() } : current);
  }

  return { draft, setField, suspend, resume, clear };
}
