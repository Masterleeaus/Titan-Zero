/**
 * ============================================================
 * © 2025 Titan Zero Private Limited
 * Original Author: BTPL Engineering Team
 * Website: https://diploy.in
 * Contact: cs@diploy.in
 *
 * Licensed under the MIT License. See the LICENSE file at the repository root.
 * Copyright (c) Titan Zero.
 * ============================================================
 */
import { createContext, useContext, useEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import i18n, { languages as staticLanguages } from "@/i18n";

interface DynamicLanguage {
  code: string;
  name: string;
  nativeName: string;
  flag: string | null;
  direction: "ltr" | "rtl";
  isDefault?: boolean;
}

type DatabaseLanguage = DynamicLanguage & { isDefault: boolean; translations: Record<string, unknown> };
function verifiedDatabaseLanguages(value: unknown): DatabaseLanguage[] {
  if (!Array.isArray(value)) return [];
  const result: DatabaseLanguage[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.code !== "string" || row.code.length < 2 || row.code.length > 5 || seen.has(row.code) ||
        typeof row.name !== "string" || !row.name || typeof row.nativeName !== "string" || !row.nativeName ||
        (row.flag !== null && typeof row.flag !== "string") ||
        (row.direction !== "ltr" && row.direction !== "rtl") ||
        row.isEnabled !== true || typeof row.isDefault !== "boolean" ||
        !row.translations || typeof row.translations !== "object" || Array.isArray(row.translations) ||
        Object.prototype.toString.call(row.translations) !== "[object Object]") continue;
    seen.add(row.code);
    result.push({ code: row.code, name: row.name, nativeName: row.nativeName, flag: typeof row.flag === "string" ? row.flag : null,
      direction: row.direction, isDefault: row.isDefault, translations: row.translations as Record<string, unknown> });
  }
  return result;
}

interface DynamicLanguagesContextType {
  languages: DynamicLanguage[];
  isLoading: boolean;
  isUsingDatabase: boolean;
  defaultLanguage: string;
  refetch: () => void;
}

const DynamicLanguagesContext = createContext<DynamicLanguagesContextType>({
  languages: staticLanguages,
  isLoading: false,
  isUsingDatabase: false,
  defaultLanguage: "en",
  refetch: () => {},
});

export function DynamicLanguagesProvider({ children }: { children: React.ReactNode }) {
  const loadedBundlesRef = useRef<Map<string, string>>(new Map());
  const hasSetDefaultRef = useRef(false);

  const { data: rawLanguages, isLoading, refetch } = useQuery<unknown>({
    queryKey: ["/api/public/platform-languages"],
    retry: 1,
    staleTime: 5 * 60 * 1000,
  });

  const dbLanguages = useMemo(() => verifiedDatabaseLanguages(rawLanguages), [rawLanguages]);

  const isUsingDatabase = useMemo(() => {
    return !!dbLanguages && dbLanguages.length > 0;
  }, [dbLanguages]);

  const defaultLanguage = useMemo(() => {
    if (dbLanguages && dbLanguages.length > 0) {
      const defaultLang = dbLanguages.find((lang) => lang.isDefault);
      return defaultLang?.code || "en";
    }
    return "en";
  }, [dbLanguages]);

  const languages = useMemo<DynamicLanguage[]>(() => {
    if (dbLanguages && dbLanguages.length > 0) {
      return dbLanguages.map((lang) => ({
        code: lang.code,
        name: lang.name,
        nativeName: lang.nativeName,
        flag: lang.flag,
        direction: lang.direction as "ltr" | "rtl",
        isDefault: lang.isDefault,
      }));
    }
    return staticLanguages;
  }, [dbLanguages]);

  useEffect(() => {
    if (!dbLanguages || dbLanguages.length === 0) return;

    let newCount = 0;
    let updatedCount = 0;

    dbLanguages.forEach((lang) => {
      try {
        const translationsHash = JSON.stringify(lang.translations);
        const previousHash = loadedBundlesRef.current.get(lang.code);
        if (previousHash !== translationsHash) {
          i18n.addResourceBundle(lang.code, "translation", lang.translations, true, true);
          loadedBundlesRef.current.set(lang.code, translationsHash);
          if (previousHash === undefined) newCount++;
          else updatedCount++;
        }
      } catch {
        // Leave a failed or malformed resource bundle unavailable.
      }
    });

    if (newCount > 0 || updatedCount > 0) {
      console.log(`[DynamicLanguages] Loaded ${newCount} new, updated ${updatedCount} languages from database`);
    }

    // Set platform default language if user hasn't manually selected one
    if (!hasSetDefaultRef.current) {
      let userSelectedLang: string | null;
      try {
        userSelectedLang = localStorage.getItem("i18nextLng");
      } catch {
        // Storage is unavailable; do not override an unknown user choice.
        hasSetDefaultRef.current = true;
        return;
      }
      const platformDefault = dbLanguages.find((lang) => lang.isDefault)?.code;
      if (platformDefault && !userSelectedLang && loadedBundlesRef.current.has(platformDefault)) {
        try {
          void i18n.changeLanguage(platformDefault).catch(() => {});
        } catch {
          // Keep the bundled locale if a change cannot be applied.
        }
      }
      hasSetDefaultRef.current = true;
    }
  }, [dbLanguages]);

  return (
    <DynamicLanguagesContext.Provider value={{ languages, isLoading, isUsingDatabase, defaultLanguage, refetch }}>
      {children}
    </DynamicLanguagesContext.Provider>
  );
}

export function useDynamicLanguages() {
  return useContext(DynamicLanguagesContext);
}
