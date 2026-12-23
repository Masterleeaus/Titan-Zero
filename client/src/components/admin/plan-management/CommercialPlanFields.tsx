/**
 * Titan Zero paid plan fields for admin plan create and edit (#707).
 *
 * A plan only grants paid AI when it carries a Titan Zero tier. The server checks the choice against the
 * owner-approved catalogue (server/engines/payment/commercial-catalogue.ts) before saving or calling Stripe; the
 * prices here are only a hint so the admin can enter the right amount.
 */
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { TFunction } from "i18next";
import type { CommercialChoice } from "@/components/admin/plan-management/shared";

// Approved by the owner on 20 December 2026; the server holds the authoritative copy.
const APPROVED_MONTHLY_AUD: Record<CommercialChoice["tier"], Record<CommercialChoice["funding"], number>> = {
  assistant: { managed: 99, byok: 79 },
  agent_team: { managed: 249, byok: 199 },
};

export interface CommercialPlanFieldsProps {
  t: TFunction<"translation", undefined>;
  value: CommercialChoice | null;
  onChange: (value: CommercialChoice | null) => void;
  idSuffix: string;
}

export function CommercialPlanFields({ t, value, onChange, idSuffix }: CommercialPlanFieldsProps) {
  const set = (patch: Partial<CommercialChoice>) => {
    const base: CommercialChoice = value ?? { tier: "assistant", funding: "managed", origin: "native" };
    onChange({ ...base, ...patch });
  };
  return (
    <div className="space-y-3 rounded-md border p-3" data-testid={`commercial-plan-${idSuffix}`}>
      <div>
        <Label>{t("adminDashboard.plans.commercialTier", "Titan Zero plan")}</Label>
        <Select
          value={value?.tier ?? "none"}
          onValueChange={(tier) => (tier === "none" ? onChange(null) : set({ tier: tier as CommercialChoice["tier"] }))}
        >
          <SelectTrigger data-testid={`select-commercial-tier-${idSuffix}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">{t("adminDashboard.plans.commercialNone", "Not a Titan Zero plan")}</SelectItem>
            <SelectItem value="assistant">{t("adminDashboard.plans.commercialAssistant", "Assistant")}</SelectItem>
            <SelectItem value="agent_team">{t("adminDashboard.plans.commercialAgentTeams", "Agent Teams")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {value && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <Label>{t("adminDashboard.plans.commercialFunding", "AI paid by")}</Label>
            <Select value={value.funding} onValueChange={(funding) => set({ funding: funding as CommercialChoice["funding"] })}>
              <SelectTrigger data-testid={`select-commercial-funding-${idSuffix}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="managed">{t("adminDashboard.plans.commercialManaged", "Titan Zero")}</SelectItem>
                <SelectItem value="byok">{t("adminDashboard.plans.commercialByok", "Customer's own AI key")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>{t("adminDashboard.plans.commercialOrigin", "Sold to")}</Label>
            <Select value={value.origin} onValueChange={(origin) => set({ origin: origin as CommercialChoice["origin"] })}>
              <SelectTrigger data-testid={`select-commercial-origin-${idSuffix}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="native">{t("adminDashboard.plans.commercialNative", "Titan Zero app businesses")}</SelectItem>
                <SelectItem value="plugin">{t("adminDashboard.plans.commercialPlugin", "Scheduling plugin sites")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <p className="sm:col-span-2 text-sm text-muted-foreground" data-testid={`text-commercial-price-${idSuffix}`}>
            {t("adminDashboard.plans.commercialPriceHint", {
              defaultValue: "Monthly Stripe price must be A${{price}}, with no yearly price or other gateway prices. Stripe must be set to AUD.",
              price: APPROVED_MONTHLY_AUD[value.tier][value.funding],
            })}
            {value.funding === "byok" &&
              ` ${t("adminDashboard.plans.commercialByokInactive", "Own-key plans must stay inactive until customers can add their own AI key.")}`}
          </p>
        </div>
      )}
    </div>
  );
}
