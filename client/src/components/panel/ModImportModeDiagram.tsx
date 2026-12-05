import type { SaveSyncMode } from '../../hooks/useMods';

interface ModImportModeDiagramProps {
  syncMode: SaveSyncMode;
  modsCount: number;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function ModImportModeDiagram({
  syncMode,
  t,
}: ModImportModeDiagramProps) {
  const isMatch = syncMode === 'match';
  const accentColor = isMatch ? 'var(--accent-selected)' : 'var(--running)';

  return (
    <div className="mods-mode-diagram" aria-hidden="true">
      <svg
        className="mods-mode-diagram__svg"
        viewBox="0 0 460 192"
        preserveAspectRatio="xMidYMid meet"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <pattern
            id="fccDiagramGrid"
            width="16"
            height="16"
            patternUnits="userSpaceOnUse"
          >
            <path
              d="M 16 0 L 0 0 0 16"
              fill="none"
              stroke="rgba(255, 255, 255, 0.035)"
              strokeWidth="1"
            />
          </pattern>
          <marker
            id="fccBeforeAfterArrow"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6.5"
            markerHeight="6.5"
            orient="auto"
          >
            <path
              d="M1.5 1.5L8.5 5L1.5 8.5"
              stroke={accentColor}
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
          </marker>
        </defs>

        {/* FCC Panel Backdrop with subtle blueprint grid */}
        <rect
          x="1"
          y="1"
          width="458"
          height="190"
          rx="10"
          className="mods-mode-diagram__bg"
        />
        <rect
          x="1"
          y="1"
          width="458"
          height="190"
          rx="10"
          fill="url(#fccDiagramGrid)"
        />

        {/* Left Card: Current server */}
        <rect
          x="12"
          y="12"
          width="186"
          height="168"
          rx="8"
          className="mods-mode-diagram__card"
        />
        <text x="24" y="31" className="mods-mode-diagram__header">
          {t('mods_from_save_diagram_before')}
        </text>
        <line
          x1="24"
          y1="39"
          x2="186"
          y2="39"
          className="mods-mode-diagram__divider"
        />

        {/* Before Row 1: Save mod */}
        <rect
          x="22"
          y="48"
          width="166"
          height="26"
          rx="6"
          className="mods-mode-diagram__item mods-mode-diagram__item--neutral"
        />
        <circle cx="33" cy="61" r="3.5" fill="var(--running)" />
        <text x="43" y="64.5" className="mods-mode-diagram__item-text">
          {t('mods_from_save_diagram_mod_save')}
        </text>
        <rect
          x="154"
          y="53.5"
          width="26"
          height="15"
          rx="4"
          className="mods-mode-diagram__badge mods-mode-diagram__badge--on"
        />
        <text
          x="167"
          y="64"
          textAnchor="middle"
          className="mods-mode-diagram__badge-text"
        >
          ON
        </text>

        {/* Before Row 2: Empty slot for new save mod */}
        <rect
          x="22"
          y="80"
          width="166"
          height="26"
          rx="6"
          className="mods-mode-diagram__item mods-mode-diagram__item--empty"
        />
        <text
          x="105"
          y="96.5"
          textAnchor="middle"
          className="mods-mode-diagram__empty-text"
        >
          —
        </text>

        {/* Before Row 3: Other mod */}
        <rect
          x="22"
          y="112"
          width="166"
          height="26"
          rx="6"
          className="mods-mode-diagram__item mods-mode-diagram__item--neutral"
        />
        <circle cx="33" cy="125" r="3.5" fill="var(--running)" />
        <text x="43" y="128.5" className="mods-mode-diagram__item-text">
          {t('mods_from_save_diagram_mod_other')}
        </text>
        <rect
          x="154"
          y="117.5"
          width="26"
          height="15"
          rx="4"
          className="mods-mode-diagram__badge mods-mode-diagram__badge--on"
        />
        <text
          x="167"
          y="128"
          textAnchor="middle"
          className="mods-mode-diagram__badge-text"
        >
          ON
        </text>

        {/* Before Row 4: Another other mod */}
        <rect
          x="22"
          y="144"
          width="166"
          height="26"
          rx="6"
          className="mods-mode-diagram__item mods-mode-diagram__item--neutral"
        />
        <circle cx="33" cy="157" r="3.5" fill="var(--running)" />
        <text x="43" y="160.5" className="mods-mode-diagram__item-text">
          {t('mods_from_save_diagram_mod_other')}
        </text>
        <rect
          x="154"
          y="149.5"
          width="26"
          height="15"
          rx="4"
          className="mods-mode-diagram__badge mods-mode-diagram__badge--on"
        />
        <text
          x="167"
          y="160"
          textAnchor="middle"
          className="mods-mode-diagram__badge-text"
        >
          ON
        </text>

        {/* Center Connector & Mode Badge */}
        <line
          x1="198"
          y1="96"
          x2="256"
          y2="96"
          stroke={accentColor}
          strokeWidth="2.2"
          markerEnd="url(#fccBeforeAfterArrow)"
        />
        <rect
          x="206"
          y="67"
          width="46"
          height="18"
          rx="5"
          className={
            isMatch
              ? 'mods-mode-diagram__mode-pill mods-mode-diagram__mode-pill--sync'
              : 'mods-mode-diagram__mode-pill mods-mode-diagram__mode-pill--add'
          }
        />
        <text
          x="229"
          y="79"
          textAnchor="middle"
          className="mods-mode-diagram__mode-pill-text"
        >
          {isMatch ? 'SYNC' : 'ADD'}
        </text>

        {/* Right Card: After import */}
        <rect
          x="262"
          y="12"
          width="186"
          height="168"
          rx="8"
          className="mods-mode-diagram__card"
        />
        <text x="274" y="31" className="mods-mode-diagram__header">
          {t('mods_from_save_diagram_after')}
        </text>
        <line
          x1="274"
          y1="39"
          x2="436"
          y2="39"
          className="mods-mode-diagram__divider"
        />

        {/* After Row 1: Save mod enabled */}
        <rect
          x="272"
          y="48"
          width="166"
          height="26"
          rx="6"
          className="mods-mode-diagram__item mods-mode-diagram__item--ok"
        />
        <circle cx="283" cy="61" r="3.5" fill="var(--running)" />
        <text x="293" y="64.5" className="mods-mode-diagram__item-text">
          {t('mods_from_save_diagram_mod_save')}
        </text>
        <rect
          x="404"
          y="53.5"
          width="26"
          height="15"
          rx="4"
          className="mods-mode-diagram__badge mods-mode-diagram__badge--on"
        />
        <text
          x="417"
          y="64"
          textAnchor="middle"
          className="mods-mode-diagram__badge-text"
        >
          ON
        </text>

        {/* After Row 2: New save mod downloaded & enabled */}
        <rect
          x="272"
          y="80"
          width="166"
          height="26"
          rx="6"
          className="mods-mode-diagram__item mods-mode-diagram__item--ok"
        />
        <circle cx="283" cy="93" r="3.5" fill="var(--running)" />
        <text x="293" y="96.5" className="mods-mode-diagram__item-text">
          {t('mods_from_save_diagram_mod_new')}
        </text>
        <rect
          x="398"
          y="85.5"
          width="32"
          height="15"
          rx="4"
          className="mods-mode-diagram__badge mods-mode-diagram__badge--on"
        />
        <text
          x="414"
          y="96"
          textAnchor="middle"
          className="mods-mode-diagram__badge-text"
        >
          NEW
        </text>

        {/* After Row 3: Other mod */}
        <rect
          x="272"
          y="112"
          width="166"
          height="26"
          rx="6"
          className={
            isMatch
              ? 'mods-mode-diagram__item mods-mode-diagram__item--off'
              : 'mods-mode-diagram__item mods-mode-diagram__item--kept'
          }
        />
        <circle
          cx="283"
          cy="125"
          r="3.5"
          fill={isMatch ? 'var(--accent-selected)' : 'var(--running)'}
          opacity={isMatch ? 0.5 : 0.9}
        />
        <text
          x="293"
          y="128.5"
          className={
            isMatch
              ? 'mods-mode-diagram__item-text mods-mode-diagram__item-text--off'
              : 'mods-mode-diagram__item-text'
          }
        >
          {t('mods_from_save_diagram_mod_other')}
        </text>
        <rect
          x="402"
          y="117.5"
          width="28"
          height="15"
          rx="4"
          className={
            isMatch
              ? 'mods-mode-diagram__badge mods-mode-diagram__badge--off'
              : 'mods-mode-diagram__badge mods-mode-diagram__badge--on'
          }
        />
        <text
          x="416"
          y="128"
          textAnchor="middle"
          className="mods-mode-diagram__badge-text"
        >
          {isMatch ? 'OFF' : 'ON'}
        </text>

        {/* After Row 4: Another other mod */}
        <rect
          x="272"
          y="144"
          width="166"
          height="26"
          rx="6"
          className={
            isMatch
              ? 'mods-mode-diagram__item mods-mode-diagram__item--off'
              : 'mods-mode-diagram__item mods-mode-diagram__item--kept'
          }
        />
        <circle
          cx="283"
          cy="157"
          r="3.5"
          fill={isMatch ? 'var(--accent-selected)' : 'var(--running)'}
          opacity={isMatch ? 0.5 : 0.9}
        />
        <text
          x="293"
          y="160.5"
          className={
            isMatch
              ? 'mods-mode-diagram__item-text mods-mode-diagram__item-text--off'
              : 'mods-mode-diagram__item-text'
          }
        >
          {t('mods_from_save_diagram_mod_other')}
        </text>
        <rect
          x="402"
          y="149.5"
          width="28"
          height="15"
          rx="4"
          className={
            isMatch
              ? 'mods-mode-diagram__badge mods-mode-diagram__badge--off'
              : 'mods-mode-diagram__badge mods-mode-diagram__badge--on'
          }
        />
        <text
          x="416"
          y="160"
          textAnchor="middle"
          className="mods-mode-diagram__badge-text"
        >
          {isMatch ? 'OFF' : 'ON'}
        </text>
      </svg>
    </div>
  );
}
