"use client";

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

interface MobileNavContextValue {
  isOpen: boolean;
  open: () => void;
  close: () => void;
}

// The header's menu button (this id) opens the sidebar's drawer.
export const MOBILE_NAV_TRIGGER_ID = "mobile-nav-trigger";

// The header's menu button opens the sidebar's drawer; this connects them.
// The default (no provider) is a drawer that never opens.
const MobileNavContext = createContext<MobileNavContextValue>({ isOpen: false, open: () => {}, close: () => {} });

export function MobileNavProvider({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback(() => {
    setIsOpen(false);
    // Back to the menu button that opened the drawer.
    requestAnimationFrame(() => document.getElementById(MOBILE_NAV_TRIGGER_ID)?.focus());
  }, []);

  return <MobileNavContext.Provider value={{ isOpen, open, close }}>{children}</MobileNavContext.Provider>;
}

export function useMobileNav(): MobileNavContextValue {
  return useContext(MobileNavContext);
}
