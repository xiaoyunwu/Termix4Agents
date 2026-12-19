/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { getBranding, type BrandingSettings } from "@/api/settings-api";
import {
  BRANDING_ICON_SELECTORS,
  captureDefaultIconHrefs,
  nextIconHref,
} from "./branding-document.ts";

const DEFAULT_APP_NAME =
  import.meta.env.VITE_ORCA === "true" ? "Termix4Agents" : "Termix";
const DEFAULT_ICON_HREFS: Record<string, string> = {};

interface BrandingContextValue {
  ready: boolean;
  appName: string;
  tagline: string;
  logo: string | null;
  /** Re-applies a freshly saved BrandingSettings without a page reload. */
  applyBranding: (settings: BrandingSettings) => void;
}

const BrandingContext = createContext<BrandingContextValue>({
  ready: false,
  appName: DEFAULT_APP_NAME,
  tagline: "",
  logo: null,
  applyBranding: () => {},
});

function applyDocumentBranding(settings: BrandingSettings): void {
  document.title = settings.appName;
  if (settings.logo) {
    captureDefaultIconHrefs(DEFAULT_ICON_HREFS, (selector) =>
      document.querySelector<HTMLLinkElement>(selector),
    );
  }
  for (const selector of BRANDING_ICON_SELECTORS) {
    const link = document.querySelector<HTMLLinkElement>(selector);
    if (!link) continue;
    link.href = nextIconHref(
      settings.logo,
      DEFAULT_ICON_HREFS[selector],
      link.href,
    );
  }
}

export function BrandingProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [branding, setBranding] = useState<BrandingSettings>({
    appName: DEFAULT_APP_NAME,
    tagline: "",
    logo: null,
  });

  const applyBranding = useCallback((settings: BrandingSettings) => {
    const branding =
      import.meta.env.VITE_ORCA === "true"
        ? { ...settings, appName: DEFAULT_APP_NAME }
        : settings;
    setBranding(branding);
    applyDocumentBranding(branding);
  }, []);

  useEffect(() => {
    let cancelled = false;
    getBranding()
      .then((settings) => {
        if (cancelled) return;
        applyBranding(settings);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [applyBranding]);

  const value = useMemo(
    () => ({
      ready,
      appName: branding.appName,
      tagline: branding.tagline,
      logo: branding.logo,
      applyBranding,
    }),
    [ready, branding, applyBranding],
  );

  return (
    <BrandingContext.Provider value={value}>
      {children}
    </BrandingContext.Provider>
  );
}

export function useBranding(): BrandingContextValue {
  return useContext(BrandingContext);
}
