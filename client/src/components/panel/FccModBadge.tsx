import { IconRosetteDiscountCheck, IconShieldCheck } from '@tabler/icons-react';
import { getFccModBadgeKind } from '../../lib/modUtils';

interface FccModBadgeProps {
  name: string | undefined | null;
  t: (key: string, ...args: (string | number)[]) => string;
}

/** Renders an official or community-approved FCC badge for listed mods. */
export function FccModBadge({ name, t }: FccModBadgeProps) {
  const kind = getFccModBadgeKind(name);
  if (!kind) return null;

  if (kind === 'official') {
    return (
      <span className="mod-install-card__official-pill">
        <IconRosetteDiscountCheck size={13} stroke={2} />
        {t('mod_portal_official_badge')}
      </span>
    );
  }

  return (
    <span className="mod-install-card__community-pill">
      <IconShieldCheck size={13} stroke={2} />
      {t('mod_portal_community_badge')}
    </span>
  );
}

