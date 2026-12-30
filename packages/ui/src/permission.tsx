import { Eye, Shield, ShieldCheck, TriangleAlert } from 'lucide-react';
import { Choice } from './choice';
import { tr } from './i18n';
import { isAdmin } from './index';

type Approval = 'workspace-write' | 'managed';
export function PermissionChoice({ value, change, label, disabled, windows, onOpenChange }: {
  value: Approval | 'read-only';
  change: (permission: Approval) => void;
  label?: string;
  disabled?: boolean;
  windows?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const admin = isAdmin();
  return <Choice
    label={label ?? tr('permission')}
    value={value}
    disabled={disabled || !admin}
    onOpenChange={onOpenChange}
    display={value === 'read-only' ? tr('readOnly') : undefined}
    options={admin ? [
      ['workspace-write', tr('defaultPermission')],
      ['managed', tr('managedPermission')],
      ['full-access', tr('fullPermission')],
    ] : [['workspace-write', tr('defaultPermission')]]}
    unavailable={(p) => p === 'full-access'}
    optionIcon={(p) => p === 'read-only' ? <Eye /> : p === 'managed' ? <ShieldCheck />
      : p === 'full-access' ? <TriangleAlert /> : <Shield />}
    hint={(p) => tr(p === 'full-access' ? 'fullHint' : p === 'managed' ? 'managedHint' : 'writeHint') +
      (windows ? ' ' + tr('windowsBoundary') : '')}
    change={(p) => { if (p === 'workspace-write' || (admin && p === 'managed')) change(p); }}
  />;
}
