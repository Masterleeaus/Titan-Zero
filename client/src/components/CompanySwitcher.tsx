/**
 * Company picker for the account menu (#471 phase 2).
 * Shown only when the signed-in user belongs to more than one company.
 * The server checks the membership and issues new tokens; the page then reloads so no
 * data cached for the previous company stays on screen.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Building2, Check } from "lucide-react";
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { apiRequest } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { purgePwaCaches } from "@/lib/pwa";

interface CompanyList {
  activeCompanyId: string | null;
  companies: Array<{ id: string; name: string | null }>;
}

export function CompanySwitcher() {
  const { t } = useTranslation();
  const [switching, setSwitching] = useState<string | null>(null);
  const { data } = useQuery<CompanyList>({ queryKey: ["/api/auth/companies"] });

  if (!data || data.companies.length < 2) return null;

  const switchTo = async (companyId: string) => {
    if (companyId === data.activeCompanyId || switching) return;
    setSwitching(companyId);
    try {
      const res = await apiRequest("POST", "/api/auth/switch-company", { companyId });
      const body = await res.json();
      AuthStorage.setToken(body.token);
      if (body.expiresIn) AuthStorage.setTokenExpiry(body.expiresIn);
      // Start the next company from a clean app cache on this device (#788).
      await purgePwaCaches();
      window.location.reload();
    } catch {
      setSwitching(null);
    }
  };

  return (
    <>
      <DropdownMenuLabel className="text-xs text-muted-foreground">
        {t("nav.switchCompany", { defaultValue: "Switch company" })}
      </DropdownMenuLabel>
      {data.companies.map((company, index) => {
        const active = company.id === data.activeCompanyId;
        const name = company.name || `${t("nav.companyFallbackName", { defaultValue: "Company" })} ${index + 1}`;
        return (
          <DropdownMenuItem
            key={company.id}
            onClick={() => switchTo(company.id)}
            disabled={switching !== null}
            className="cursor-pointer"
            data-testid={`button-switch-company-${company.id}`}
          >
            <Building2 className="mr-2 h-4 w-4" />
            <span className="flex-1 truncate">{name}</span>
            {active && <Check className="ml-2 h-4 w-4" aria-label="Current company" />}
          </DropdownMenuItem>
        );
      })}
      <DropdownMenuSeparator />
    </>
  );
}
