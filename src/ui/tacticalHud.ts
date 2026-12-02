import { getShipBlueprint } from '../data/shipSchema.ts';
import type {
  AttitudeMode,
  ManeuverPrediction,
  ScenarioId,
  ShipState,
  SimulationState,
} from '../sim/types.ts';
import { distanceVec3, dotVec3, normalizeVec3, subVec3 } from '../sim/vec3.ts';

export interface ManeuverDraft {
  progradeMps: number;
  normalMps: number;
  radialMps: number;
  leadTimeSec: number;
}

export interface TacticalHudCallbacks {
  onSwitchScenario: (scenario: ScenarioId) => void;
  onToggleRadiators: () => void;
  onSetManualThrottle: (throttle: number) => void;
  onDeployDrone: (all: boolean) => void;
  onSetAttitude: (mode: AttitudeMode) => void;
  onManeuverDraftChange: (draft: ManeuverDraft) => void;
  onPlotIntercept: () => ManeuverDraft | null;
  onExecuteOrAbortBurn: (draft: ManeuverDraft) => void;
  onSelectTarget: (targetId: string | null) => void;
  onCycleTarget: () => void;
  onFireRailgun: () => void;
  onToggleLasers: () => void;
  onFireTorpedo: () => void;
  onSetAutoPd: (enabled: boolean) => void;
  onSetOpforAi: (enabled: boolean) => void;
}

function formatRange(m: number): string {
  if (m < 1000) return `${m.toFixed(0)} m`;
  if (m < 1_000_000) return `${(m / 1000).toFixed(2)} km`;
  return `${(m / 1_000_000).toFixed(2)} Mm`;
}

function formatLogTs(sec: number): string {
  const s = Math.floor(sec);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export class TacticalHud {
  public readonly draft: ManeuverDraft = {
    progradeMps: 0,
    normalMps: 0,
    radialMps: 0,
    leadTimeSec: 15,
  };

  private readonly drawerEl: HTMLElement;
  private readonly drawerToggleBtn: HTMLButtonElement;
  private readonly tabButtons: HTMLButtonElement[];
  private readonly tabPanes: HTMLElement[];
  private readonly scenarioButtons: HTMLButtonElement[];

  // Systems tab elements
  private readonly sysTempValEl: HTMLElement;
  private readonly sysTempBarEl: HTMLElement;
  private readonly sysRadStatusEl: HTMLElement;
  private readonly sysThermalWarnEl: HTMLElement;
  private readonly btnToggleRad: HTMLButtonElement;
  private readonly sysThrottleValEl: HTMLElement;
  private readonly sliderThrottle: HTMLInputElement;
  private readonly sysHullValEl: HTMLElement;
  private readonly sysArmorNoseEl: HTMLElement;
  private readonly sysArmorFlankEl: HTMLElement;
  private readonly sysArmorAftEl: HTMLElement;
  private readonly sysDroneBayBlock: HTMLElement;
  private readonly sysDronesValEl: HTMLElement;
  private readonly btnDeployDrone: HTMLButtonElement;
  private readonly btnDeployAll: HTMLButtonElement;

  // Maneuver tab elements
  private readonly manAttValEl: HTMLElement;
  private readonly attButtons: HTMLButtonElement[];
  private readonly sliderPro: HTMLInputElement;
  private readonly sliderNrm: HTMLInputElement;
  private readonly sliderRad: HTMLInputElement;
  private readonly sliderLead: HTMLInputElement;
  private readonly manProValEl: HTMLElement;
  private readonly manNrmValEl: HTMLElement;
  private readonly manRadValEl: HTMLElement;
  private readonly manLeadValEl: HTMLElement;
  private readonly manTotalDvEl: HTMLElement;
  private readonly manCaValEl: HTMLElement;
  private readonly btnExecBurn: HTMLButtonElement;

  // Weapons tab elements
  private readonly selectTarget: HTMLSelectElement;
  private readonly wpnTgtRangeEl: HTMLElement;
  private readonly wpnTgtHullEl: HTMLElement;
  private readonly wpnTgtHullBarEl: HTMLElement;
  private readonly btnFireRailgun: HTMLButtonElement;
  private readonly wpnRailAmmoEl: HTMLElement;
  private readonly btnToggleLasers: HTMLButtonElement;
  private readonly wpnLaserStateEl: HTMLElement;
  private readonly btnFireTorpedo: HTMLButtonElement;
  private readonly wpnTorpAmmoEl: HTMLElement;
  private readonly chkAutoPd: HTMLInputElement;
  private readonly chkOpforAi: HTMLInputElement;

  // Event log
  private readonly logEl: HTMLElement;
  private lastLogId = -1;
  private lastTargetOptionsKey = '';

  constructor(private readonly callbacks: TacticalHudCallbacks) {
    this.drawerEl = document.getElementById('tactical-drawer')!;
    this.drawerToggleBtn = document.getElementById('btn-drawer-toggle') as HTMLButtonElement;
    this.tabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-tab]'));
    this.tabPanes = Array.from(document.querySelectorAll<HTMLElement>('[data-pane]'));
    this.scenarioButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-scenario]'));

    this.sysTempValEl = document.getElementById('sys-temp-val')!;
    this.sysTempBarEl = document.getElementById('sys-temp-bar')!;
    this.sysRadStatusEl = document.getElementById('sys-rad-status')!;
    this.sysThermalWarnEl = document.getElementById('sys-thermal-warn')!;
    this.btnToggleRad = document.getElementById('btn-toggle-radiators') as HTMLButtonElement;
    this.sysThrottleValEl = document.getElementById('sys-throttle-val')!;
    this.sliderThrottle = document.getElementById('slider-throttle') as HTMLInputElement;
    this.sysHullValEl = document.getElementById('sys-hull-val')!;
    this.sysArmorNoseEl = document.getElementById('sys-armor-nose')!;
    this.sysArmorFlankEl = document.getElementById('sys-armor-flank')!;
    this.sysArmorAftEl = document.getElementById('sys-armor-aft')!;
    this.sysDroneBayBlock = document.getElementById('sys-drone-bay-block')!;
    this.sysDronesValEl = document.getElementById('sys-drones-val')!;
    this.btnDeployDrone = document.getElementById('btn-deploy-drone') as HTMLButtonElement;
    this.btnDeployAll = document.getElementById('btn-deploy-all') as HTMLButtonElement;

    this.manAttValEl = document.getElementById('man-att-val')!;
    this.attButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-attitude]'));
    this.sliderPro = document.getElementById('slider-dv-pro') as HTMLInputElement;
    this.sliderNrm = document.getElementById('slider-dv-nrm') as HTMLInputElement;
    this.sliderRad = document.getElementById('slider-dv-rad') as HTMLInputElement;
    this.sliderLead = document.getElementById('slider-dv-lead') as HTMLInputElement;
    this.manProValEl = document.getElementById('man-pro-val')!;
    this.manNrmValEl = document.getElementById('man-nrm-val')!;
    this.manRadValEl = document.getElementById('man-rad-val')!;
    this.manLeadValEl = document.getElementById('man-lead-val')!;
    this.manTotalDvEl = document.getElementById('man-total-dv')!;
    this.manCaValEl = document.getElementById('man-ca-val')!;
    this.btnExecBurn = document.getElementById('btn-exec-burn') as HTMLButtonElement;

    this.selectTarget = document.getElementById('select-target') as HTMLSelectElement;
    this.wpnTgtRangeEl = document.getElementById('wpn-tgt-range')!;
    this.wpnTgtHullEl = document.getElementById('wpn-tgt-hull')!;
    this.wpnTgtHullBarEl = document.getElementById('wpn-tgt-hull-bar')!;
    this.btnFireRailgun = document.getElementById('btn-fire-railgun') as HTMLButtonElement;
    this.wpnRailAmmoEl = document.getElementById('wpn-rail-ammo')!;
    this.btnToggleLasers = document.getElementById('btn-toggle-lasers') as HTMLButtonElement;
    this.wpnLaserStateEl = document.getElementById('wpn-laser-state')!;
    this.btnFireTorpedo = document.getElementById('btn-fire-torpedo') as HTMLButtonElement;
    this.wpnTorpAmmoEl = document.getElementById('wpn-torp-ammo')!;
    this.chkAutoPd = document.getElementById('chk-auto-pd') as HTMLInputElement;
    this.chkOpforAi = document.getElementById('chk-opfor-ai') as HTMLInputElement;

    this.logEl = document.getElementById('tactical-log')!;

    this.bindEvents();
  }

  public setActiveTab(tab: 'systems' | 'maneuver' | 'weapons'): void {
    for (const btn of this.tabButtons) {
      btn.classList.toggle('is-active', btn.dataset.tab === tab);
    }
    for (const pane of this.tabPanes) {
      pane.classList.toggle('is-active', pane.dataset.pane === tab);
    }
  }

  public setScenarioActive(scenario: ScenarioId): void {
    for (const btn of this.scenarioButtons) {
      btn.classList.toggle('is-active', btn.dataset.scenario === scenario);
    }
  }

  public clearManeuverDraft(): void {
    this.draft.progradeMps = 0;
    this.draft.normalMps = 0;
    this.draft.radialMps = 0;
    this.draft.leadTimeSec = 15;
    this.syncDraftSliders();
    this.callbacks.onManeuverDraftChange({ ...this.draft });
  }

  public applyDraft(draft: Partial<ManeuverDraft>): void {
    if (draft.progradeMps !== undefined) this.draft.progradeMps = draft.progradeMps;
    if (draft.normalMps !== undefined) this.draft.normalMps = draft.normalMps;
    if (draft.radialMps !== undefined) this.draft.radialMps = draft.radialMps;
    if (draft.leadTimeSec !== undefined) this.draft.leadTimeSec = draft.leadTimeSec;
    this.syncDraftSliders();
    this.callbacks.onManeuverDraftChange({ ...this.draft });
  }

  private syncDraftSliders(): void {
    this.sliderPro.value = String(Math.round(this.draft.progradeMps));
    this.sliderNrm.value = String(Math.round(this.draft.normalMps));
    this.sliderRad.value = String(Math.round(this.draft.radialMps));
    this.sliderLead.value = String(Math.round(this.draft.leadTimeSec));
    this.manProValEl.textContent = `${this.draft.progradeMps >= 0 ? '+' : ''}${this.draft.progradeMps.toFixed(1)} m/s`;
    this.manNrmValEl.textContent = `${this.draft.normalMps >= 0 ? '+' : ''}${this.draft.normalMps.toFixed(1)} m/s`;
    this.manRadValEl.textContent = `${this.draft.radialMps >= 0 ? '+' : ''}${this.draft.radialMps.toFixed(1)} m/s`;
    this.manLeadValEl.textContent = `T+ ${Math.round(this.draft.leadTimeSec)} s`;
    const total = Math.hypot(this.draft.progradeMps, this.draft.normalMps, this.draft.radialMps);
    this.manTotalDvEl.textContent = `${total.toFixed(1)} m/s`;
  }

  private bindEvents(): void {
    this.drawerToggleBtn.addEventListener('click', () => {
      const collapsed = this.drawerEl.classList.toggle('is-collapsed');
      this.drawerToggleBtn.textContent = collapsed ? '+' : '–';
    });

    for (const btn of this.tabButtons) {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as 'systems' | 'maneuver' | 'weapons';
        if (tab) this.setActiveTab(tab);
      });
    }

    for (const btn of this.scenarioButtons) {
      btn.addEventListener('click', () => {
        const scen = btn.dataset.scenario as ScenarioId;
        if (scen) this.callbacks.onSwitchScenario(scen);
      });
    }

    this.btnToggleRad.addEventListener('click', () => this.callbacks.onToggleRadiators());

    this.sliderThrottle.addEventListener('input', () => {
      this.callbacks.onSetManualThrottle(Number(this.sliderThrottle.value) / 100);
    });
    document.getElementById('btn-throttle-full')!.addEventListener('click', () => {
      this.callbacks.onSetManualThrottle(1.0);
    });
    document.getElementById('btn-throttle-cut')!.addEventListener('click', () => {
      this.callbacks.onSetManualThrottle(0.0);
    });

    this.btnDeployDrone.addEventListener('click', () => this.callbacks.onDeployDrone(false));
    this.btnDeployAll.addEventListener('click', () => this.callbacks.onDeployDrone(true));

    for (const btn of this.attButtons) {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.attitude as AttitudeMode;
        if (mode) this.callbacks.onSetAttitude(mode);
      });
    }

    const onSlider = () => {
      this.draft.progradeMps = Number(this.sliderPro.value);
      this.draft.normalMps = Number(this.sliderNrm.value);
      this.draft.radialMps = Number(this.sliderRad.value);
      this.draft.leadTimeSec = Number(this.sliderLead.value);
      this.syncDraftSliders();
      this.callbacks.onManeuverDraftChange({ ...this.draft });
    };
    this.sliderPro.addEventListener('input', onSlider);
    this.sliderNrm.addEventListener('input', onSlider);
    this.sliderRad.addEventListener('input', onSlider);
    this.sliderLead.addEventListener('input', onSlider);

    document.getElementById('btn-plot-intercept')!.addEventListener('click', () => {
      const solved = this.callbacks.onPlotIntercept();
      if (solved) this.applyDraft(solved);
    });
    document.getElementById('btn-clear-burn')!.addEventListener('click', () => {
      this.clearManeuverDraft();
    });
    this.btnExecBurn.addEventListener('click', () => {
      this.callbacks.onExecuteOrAbortBurn({ ...this.draft });
    });

    this.selectTarget.addEventListener('change', () => {
      this.callbacks.onSelectTarget(this.selectTarget.value || null);
    });
    document.getElementById('btn-cycle-target')!.addEventListener('click', () => {
      this.callbacks.onCycleTarget();
    });
    this.btnFireRailgun.addEventListener('click', () => this.callbacks.onFireRailgun());
    this.btnToggleLasers.addEventListener('click', () => this.callbacks.onToggleLasers());
    this.btnFireTorpedo.addEventListener('click', () => this.callbacks.onFireTorpedo());

    this.chkAutoPd.addEventListener('change', () => {
      this.callbacks.onSetAutoPd(this.chkAutoPd.checked);
    });
    this.chkOpforAi.addEventListener('change', () => {
      this.callbacks.onSetOpforAi(this.chkOpforAi.checked);
    });

    this.syncDraftSliders();
  }

  public update(
    state: SimulationState,
    activeShip: ShipState,
    prediction: ManeuverPrediction | null
  ): void {
    const bp = getShipBlueprint(activeShip.blueprintId);

    // 1. Systems Tab
    this.sysTempValEl.textContent = `${Math.round(activeShip.coreTempK)} / ${bp.thermal.maxCoreTempK} K`;
    const tempRatio = Math.min(100, Math.max(2, ((activeShip.coreTempK - 265) / (bp.thermal.maxCoreTempK - 265)) * 100));
    this.sysTempBarEl.style.width = `${tempRatio.toFixed(1)}%`;
    this.sysThermalWarnEl.classList.toggle('is-hidden', !activeShip.thermalThrottled);

    const radPct = Math.round(activeShip.radiatorDeployed * 100);
    const radLabel = activeShip.radiatorTarget > 0.5 ? 'DEPLOYED' : 'STOWED';
    this.sysRadStatusEl.textContent = `RADIATORS: ${radPct}% (${radLabel})`;
    this.btnToggleRad.innerHTML =
      activeShip.radiatorTarget > 0.5
        ? 'RETRACT RADIATORS <kbd>R</kbd>'
        : 'DEPLOY RADIATORS <kbd>R</kbd>';

    const thrPct = Math.round(activeShip.throttle * 100);
    this.sysThrottleValEl.textContent = `${thrPct}%`;
    if (document.activeElement !== this.sliderThrottle) {
      this.sliderThrottle.value = String(Math.round(activeShip.manualThrottle * 100));
    }

    this.sysHullValEl.textContent = activeShip.destroyed
      ? 'DESTROYED'
      : `${Math.round(activeShip.hullIntegrity * 100)}%`;
    this.sysArmorNoseEl.style.width = `${Math.round(activeShip.armorIntegrity.nose * 100)}%`;
    this.sysArmorFlankEl.style.width = `${Math.round(activeShip.armorIntegrity.flank * 100)}%`;
    this.sysArmorAftEl.style.width = `${Math.round(activeShip.armorIntegrity.aft * 100)}%`;

    if (activeShip.dockedBays.length > 0) {
      this.sysDroneBayBlock.classList.remove('is-hidden');
      const remaining = activeShip.dockedBays.filter(Boolean).length;
      this.sysDronesValEl.textContent = `${remaining} / ${activeShip.dockedBays.length} DOCKED`;
      this.btnDeployDrone.disabled = remaining === 0 || activeShip.destroyed;
      this.btnDeployAll.disabled = remaining === 0 || activeShip.destroyed;
    } else {
      this.sysDroneBayBlock.classList.add('is-hidden');
    }

    // 2. Maneuver Tab
    this.manAttValEl.textContent = activeShip.attitudeMode.toUpperCase();
    for (const btn of this.attButtons) {
      btn.classList.toggle('is-active', btn.dataset.attitude === activeShip.attitudeMode);
    }

    if (activeShip.maneuver?.executing) {
      const rem = Math.hypot(
        activeShip.maneuver.remainingDvWorld.x,
        activeShip.maneuver.remainingDvWorld.y,
        activeShip.maneuver.remainingDvWorld.z
      );
      this.btnExecBurn.classList.remove('hud-btn--amber');
      this.btnExecBurn.classList.add('hud-btn--danger');
      this.btnExecBurn.innerHTML = `ABORT BURN (${rem.toFixed(1)} m/s) <kbd>B</kbd>`;
    } else {
      this.btnExecBurn.classList.remove('hud-btn--danger');
      this.btnExecBurn.classList.add('hud-btn--amber');
      this.btnExecBurn.innerHTML = 'EXECUTE BURN <kbd>B</kbd>';
    }

    if (prediction?.closestApproach) {
      const ca = prediction.closestApproach;
      this.manCaValEl.textContent = `${formatRange(ca.distanceM)} @ T+${Math.round(ca.timeSec)}s`;
    } else {
      this.manCaValEl.textContent = '—';
    }

    // 3. Weapons Tab
    const candidates = state.ships.filter((s) => s.id !== activeShip.id);
    const optionsKey = candidates.map((c) => `${c.id}:${c.destroyed ? 1 : 0}`).join('|');
    if (optionsKey !== this.lastTargetOptionsKey) {
      this.lastTargetOptionsKey = optionsKey;
      this.selectTarget.innerHTML = '<option value="">— NO TARGET LOCK —</option>';
      for (const c of candidates) {
        const opt = document.createElement('option');
        opt.value = c.id;
        opt.textContent = `${c.name.toUpperCase()} [${c.faction.toUpperCase()}]${c.destroyed ? ' (DESTROYED)' : ''}`;
        this.selectTarget.appendChild(opt);
      }
    }
    if (this.selectTarget.value !== (activeShip.targetShipId ?? '')) {
      this.selectTarget.value = activeShip.targetShipId ?? '';
    }

    const target = activeShip.targetShipId
      ? state.ships.find((s) => s.id === activeShip.targetShipId)
      : undefined;
    if (target) {
      const dist = distanceVec3(activeShip.position, target.position);
      const los = normalizeVec3(subVec3(target.position, activeShip.position));
      const relVel = subVec3(activeShip.velocity, target.velocity);
      const closure = dotVec3(relVel, los);
      this.wpnTgtRangeEl.textContent = `${formatRange(dist)} (${closure >= 0 ? '+' : ''}${closure.toFixed(0)} m/s)`;
      this.wpnTgtHullEl.textContent = target.destroyed
        ? 'DESTROYED'
        : `${Math.round(target.hullIntegrity * 100)}%`;
      this.wpnTgtHullBarEl.style.width = `${Math.round(target.hullIntegrity * 100)}%`;
    } else {
      this.wpnTgtRangeEl.textContent = '—';
      this.wpnTgtHullEl.textContent = '—';
      this.wpnTgtHullBarEl.style.width = '0%';
    }

    // Ammo counts per weapon class on active ship
    let railAmmo = 0;
    let railMounts = 0;
    let laserMounts = 0;
    let torpAmmo = 0;
    let torpBanks = 0;
    for (const hp of bp.hardpoints) {
      const rt = activeShip.hardpoints[hp.id];
      if (!rt) continue;
      if (hp.kind === 'railgun') {
        railMounts++;
        railAmmo += rt.ammo;
      } else if (hp.kind === 'laser_pd') {
        laserMounts++;
      } else if (hp.kind === 'vls') {
        torpBanks++;
        torpAmmo += rt.ammo;
      }
    }

    this.btnFireRailgun.disabled = railMounts === 0 || railAmmo === 0 || activeShip.destroyed;
    this.wpnRailAmmoEl.textContent = railMounts > 0 ? `${railAmmo} RDS` : 'N/A';

    this.btnToggleLasers.disabled = laserMounts === 0 || activeShip.destroyed;
    this.btnToggleLasers.classList.toggle('is-active', activeShip.laserFireActive);
    this.wpnLaserStateEl.textContent =
      laserMounts === 0 ? 'N/A' : activeShip.laserFireActive ? 'FIRING' : 'STANDBY';

    this.btnFireTorpedo.disabled = torpBanks === 0 || torpAmmo === 0 || activeShip.destroyed;
    this.wpnTorpAmmoEl.textContent = torpBanks > 0 ? `${torpAmmo} CELLS` : 'N/A';

    this.chkAutoPd.checked = activeShip.autoPdEnabled;
    this.chkOpforAi.checked = state.opforAiEnabled;

    // 4. Tactical Event Log (last 4 entries)
    const latest = state.tacticalLog[state.tacticalLog.length - 1];
    const latestId = latest?.id ?? -1;
    if (latestId !== this.lastLogId) {
      this.lastLogId = latestId;
      const slice = state.tacticalLog.slice(-4);
      this.logEl.innerHTML = slice
        .map(
          (entry) =>
            `<div class="tactical-log-line tactical-log-line--${entry.category}"><span class="tactical-log-ts">[${formatLogTs(entry.simTimeSec)}]</span><span>${entry.text}</span></div>`
        )
        .join('');
    }
  }
}
