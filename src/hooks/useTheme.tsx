/* eslint-disable react-refresh/only-export-components */
import { createContext, useContext, useState, useLayoutEffect, useCallback, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { type Theme, DEFAULT_THEME_ID, loadThemes, applyTheme } from "../lib/themes";
import { ENABLED_THEME_IDS, selectableThemes } from "../lib/constants";

// loads themes from JSON, persists selection, applies CSS vars

const STORAGE_KEY = "beacon-theme";
const EMPTY_THEMES: Theme[] = [];

interface ThemeCtx {
  themeId: string;
  themes: Theme[];
  setThemeId: (id: string) => void;
  // bumps every time CSS vars are (re)applied — themeId alone misses the initial load, where the
  // saved id is already in state before the vars land, so readers of computed styles key on this
  paletteRev: number;
}

const ThemeContext = createContext<ThemeCtx>({
  themeId: DEFAULT_THEME_ID,
  themes: [],
  setThemeId: () => {},
  paletteRev: 0,
});

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { data: themes = EMPTY_THEMES } = useQuery({
    queryKey: ["runtime-themes"],
    queryFn: loadThemes,
    staleTime: Infinity,
    gcTime: Infinity,
    // loadThemes supplies the bundled fallback even when the browser reports offline.
    networkMode: "always",
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const [paletteRev, setPaletteRev] = useState(0);
  const [themeId, setThemeIdState] = useState(
    () => localStorage.getItem(STORAGE_KEY) ?? DEFAULT_THEME_ID,
  );

  useLayoutEffect(() => {
    if (!themes.length) return;
    const saved = localStorage.getItem(STORAGE_KEY);
    // Apply the resolved palette before publishing the revision used by canvas consumers.
    const selectable = selectableThemes(themes, ENABLED_THEME_IDS);
    const match = selectable.find((t) => t.id === saved) ?? selectable[0] ?? themes[0];
    if (!match) return;
    applyTheme(match);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Notify canvas readers after external CSS changes.
    setPaletteRev((r) => r + 1);
    setThemeIdState(match.id);
  }, [themes]);

  const setThemeId = useCallback(
    (id: string) => {
      const match = themes.find((t) => t.id === id);
      if (!match) return;
      applyTheme(match);
      setPaletteRev((r) => r + 1);
      localStorage.setItem(STORAGE_KEY, id);
      setThemeIdState(id);
    },
    [themes],
  );

  return (
    <ThemeContext.Provider value={{ themeId, themes, setThemeId, paletteRev }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
