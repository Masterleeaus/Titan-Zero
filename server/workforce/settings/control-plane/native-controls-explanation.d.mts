import type { ControlsDocument } from '../../../modules/approvals/company-policy.ts';

type ControlKey = 'requireApprovalFor' | 'deniedTools';
type NativeControlsInputs = { readonly policy: Pick<ControlsDocument['policy'], ControlKey> };

export interface NativeControlsExplanation {
  readonly companyId: string;
  readonly advisoryOnly: true;
  readonly grantsAuthority: false;
  readonly executionPermitted: false;
  readonly origins: Readonly<Record<ControlKey, 'default' | 'company'>>;
  readonly protectedActions: readonly {
    readonly action: string;
    readonly requiresOwnerApproval: true;
    readonly approvalSatisfied: false;
  }[];
}

export function projectNativeControlsExplanation(
  companyId: string,
  document: NativeControlsInputs,
  defaults: NativeControlsInputs,
  configured: boolean,
  ownerRules: readonly string[],
): NativeControlsExplanation;
