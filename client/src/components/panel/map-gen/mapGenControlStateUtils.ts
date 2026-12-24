import type { ControlUi, MapGenUiState } from '../../../lib/mapGen/types';

export function defaultControl(): ControlUi {
  return { enabled: true, frequency: 5, size: 5, richness: 5 };
}

export function getControl(
  ui: MapGenUiState,
  planetId: string,
  controlId: string,
): ControlUi {
  return ui.planets[planetId]?.[controlId] || defaultControl();
}

export function updateControl(
  ui: MapGenUiState,
  planetId: string,
  controlId: string,
  patch: Partial<ControlUi>,
): MapGenUiState {
  const planets = { ...ui.planets };
  const base = planets[planetId]?.[controlId] || {
    enabled: true,
    frequency: 5,
    size: 5,
    richness: 5,
  };
  const updated: ControlUi = { ...base, ...patch };
  planets[planetId] = { ...(planets[planetId] || {}), [controlId]: updated };
  for (const [pid, ctrls] of Object.entries(planets)) {
    if (pid !== planetId && ctrls?.[controlId]) {
      planets[pid] = { ...ctrls, [controlId]: updated };
    }
  }
  return { ...ui, planets };
}
