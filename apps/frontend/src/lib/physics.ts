import type {
  PhysicsPlausibilityOut,
  PhysicsResidualsOut,
  PhysicsViolationOut,
} from '@/lib/types';

const API_526_ORIFICE_AREA_IN2: Record<string, number> = {
  D: 0.11,
  E: 0.196,
  F: 0.307,
  G: 0.503,
  H: 0.785,
  J: 1.287,
  K: 1.838,
  L: 2.853,
  M: 3.6,
  N: 4.34,
  P: 6.38,
  Q: 11.05,
  R: 16.0,
  T: 26.0,
};

const IN2_TO_MM2 = 645.16;

export interface LivePhysicsInput {
  setPressure: number | null;
  pop1?: number | null;
  pop2?: number | null;
  reseatPressure?: number | null;
  hgt1?: number | null;
  hgt2?: number | null;
  pop1FailFlag?: boolean;
  valveSize?: string | null;
  orificeDesignation?: string | null;
  prevHgt2?: number | null;
}

export interface LivePhysicsFieldResult {
  summary: PhysicsPlausibilityOut;
  flaggedFields: Record<
    'set_pressure' | 'pop_1' | 'pop_2' | 'reseat_pressure' | 'hgt_1' | 'hgt_2' | 'valve_size',
    'CRITICAL' | 'WARNING' | null
  >;
}

function cleanNum(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return v;
}

function roundOpt(v: number | null, digits = 4): number | null {
  if (v === null || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

export function parseValveSizeClient(
  rawSize?: string | null,
  orificeOverride?: string | null,
): { inletIn: number | null; outletIn: number | null; orificeCode: string } {
  const override =
    orificeOverride && !['', 'NONE', 'NAN'].includes(orificeOverride.trim().toUpperCase())
      ? orificeOverride.trim().toUpperCase()
      : null;
  if (!rawSize) return { inletIn: null, outletIn: null, orificeCode: override ?? 'NONE' };

  const s = rawSize.trim().toUpperCase().replaceAll('"', '').replaceAll(' ', '');
  if (!s || ['NAN', 'NONE', 'N/A', 'NIL'].includes(s)) {
    return { inletIn: null, outletIn: null, orificeCode: override ?? 'NONE' };
  }

  const apiMatch = /^(\d+(?:\.\d+)?)([D-T])(\d+(?:\.\d+)?)$/.exec(s);
  if (apiMatch) {
    return {
      inletIn: Number(apiMatch[1]),
      outletIn: Number(apiMatch[3]),
      orificeCode: apiMatch[2],
    };
  }

  const dnMatch = /^DN(\d+)$/.exec(s);
  if (dnMatch) {
    const inches = Math.round((Number(dnMatch[1]) / 25.4) * 100) / 100;
    return { inletIn: inches, outletIn: inches, orificeCode: override ?? 'NONE' };
  }

  const parseFrac = (tok: string): number | null => {
    if (tok.includes('/')) {
      const [n, d] = tok.split('/');
      const num = Number(n);
      const den = Number(d);
      if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
      return num / den;
    }
    const v = Number(tok);
    return Number.isFinite(v) ? v : null;
  };

  if (s.includes('X')) {
    const [l, r] = s.split('X');
    const inletIn = parseFrac(l);
    const outletIn = parseFrac(r);
    return { inletIn, outletIn, orificeCode: override ?? 'NONE' };
  }

  if (s === '11/2') {
    return { inletIn: 1.5, outletIn: 1.5, orificeCode: override ?? 'NONE' };
  }

  const single = parseFrac(s);
  return { inletIn: single, outletIn: single, orificeCode: override ?? 'NONE' };
}

function estimateOrificeAreaMm2(
  orificeCode: string,
  inletIn: number | null,
): number | null {
  const code = orificeCode.trim().toUpperCase();
  if (code in API_526_ORIFICE_AREA_IN2) {
    return API_526_ORIFICE_AREA_IN2[code] * IN2_TO_MM2;
  }
  if (inletIn !== null && inletIn > 0) {
    const throatIn = 0.55 * inletIn;
    return Math.PI * (throatIn * 0.5) ** 2 * IN2_TO_MM2;
  }
  return null;
}

export function evaluateBenchPhysicsClient(input: LivePhysicsInput): LivePhysicsFieldResult {
  const violations: PhysicsViolationOut[] = [];
  let checksRun = 0;

  const flaggedFields: LivePhysicsFieldResult['flaggedFields'] = {
    set_pressure: null,
    pop_1: null,
    pop_2: null,
    reseat_pressure: null,
    hgt_1: null,
    hgt_2: null,
    valve_size: null,
  };

  const markField = (
    field: keyof LivePhysicsFieldResult['flaggedFields'],
    sev: 'CRITICAL' | 'WARNING',
  ) => {
    if (flaggedFields[field] === 'CRITICAL') return;
    flaggedFields[field] = sev;
  };

  const setP = cleanNum(input.setPressure);
  const pop1 = cleanNum(input.pop1);
  const pop2 = cleanNum(input.pop2);
  const reseatP = cleanNum(input.reseatPressure);
  const hgt1 = cleanNum(input.hgt1);
  const hgt2 = cleanNum(input.hgt2);
  const prevHgt2 = cleanNum(input.prevHgt2);
  const { inletIn, outletIn, orificeCode } = parseValveSizeClient(
    input.valveSize,
    input.orificeDesignation,
  );

  // 1. Positive values check
  checksRun += 1;
  const nonPos: string[] = [];
  if (setP !== null && setP <= 0) {
    nonPos.push(`Set pressure (${setP})`);
    markField('set_pressure', 'CRITICAL');
  }
  if (pop1 !== null && pop1 <= 0) {
    nonPos.push(`1st pop (${pop1})`);
    markField('pop_1', 'CRITICAL');
  }
  if (pop2 !== null && pop2 <= 0) {
    nonPos.push(`2nd pop (${pop2})`);
    markField('pop_2', 'CRITICAL');
  }
  if (reseatP !== null && reseatP <= 0) {
    nonPos.push(`Reseat (${reseatP})`);
    markField('reseat_pressure', 'CRITICAL');
  }
  if (hgt1 !== null && hgt1 <= 0) {
    nonPos.push(`1st height (${hgt1})`);
    markField('hgt_1', 'CRITICAL');
  }
  if (hgt2 !== null && hgt2 <= 0) {
    nonPos.push(`2nd height (${hgt2})`);
    markField('hgt_2', 'CRITICAL');
  }
  if (nonPos.length > 0) {
    violations.push({
      code: 'NON_POSITIVE_MEASUREMENT',
      law: 'Zero or Negative Value',
      severity: 'CRITICAL',
      likely_cause: 'DATA_OR_GAUGE_ERROR',
      message: `Values must be greater than zero: ${nonPos.join(', ')}.`,
      guidance: 'Fix the zero or negative number.',
    });
  }

  const validSet = setP !== null && setP > 0;
  const validP1 = pop1 !== null && pop1 > 0;
  const validP2 = pop2 !== null && pop2 > 0;
  const validReseat = reseatP !== null && reseatP > 0;
  const validH1 = hgt1 !== null && hgt1 > 0;
  const validH2 = hgt2 !== null && hgt2 > 0;

  const activePop = validP2 ? pop2 : validP1 ? pop1 : null;
  let popToReseatMarginBar: number | null = null;
  let actualPopBlowdownPct: number | null = null;

  // 2. Reseat vs Pop Pressure
  if (validReseat && reseatP !== null) {
    checksRun += 1;
    if (activePop !== null) {
      popToReseatMarginBar = activePop - reseatP;
      actualPopBlowdownPct = ((activePop - reseatP) / activePop) * 100;

      if (reseatP >= activePop) {
        markField('reseat_pressure', 'CRITICAL');
        markField(validP2 ? 'pop_2' : 'pop_1', 'WARNING');
        violations.push({
          code: 'RESEAT_EXCEEDS_POP',
          law: 'Reseat Higher Than Pop',
          severity: 'CRITICAL',
          likely_cause: 'DATA_OR_GAUGE_ERROR',
          message: `Reseat (${reseatP.toFixed(2)} bar) cannot be equal to or higher than pop pressure (${activePop.toFixed(2)} bar).`,
          guidance:
            'A relief valve must close at a lower pressure than it opens. Check if Pop and Reseat were swapped or misread.',
        });
      } else {
        if (validSet && setP !== null && reseatP >= setP) {
          markField('reseat_pressure', 'WARNING');
          violations.push({
            code: 'RESEAT_ABOVE_NOMINAL_SET',
            law: 'Reseat Above Set Pressure',
            severity: 'WARNING',
            likely_cause: 'EITHER_DATA_OR_MECHANICAL',
            message: `Reseat (${reseatP.toFixed(2)} bar) is below pop (${activePop.toFixed(2)} bar), but still at or above set pressure (${setP.toFixed(2)} bar).`,
            guidance: 'Adjust the valve down to set pressure or re-check the reseat reading.',
          });
        }

        if (actualPopBlowdownPct < 2.0 && activePop >= 2.0) {
          markField('reseat_pressure', 'WARNING');
          violations.push({
            code: 'CHATTER_RISK_NARROW_BLOWDOWN',
            law: 'Reseat Too Close to Pop',
            severity: 'WARNING',
            likely_cause: 'MECHANICAL_FAULT',
            message: `Reseat (${reseatP.toFixed(2)} bar) is within ${actualPopBlowdownPct.toFixed(1)}% of pop (${activePop.toFixed(2)} bar), which is too narrow (<2%).`,
            guidance:
              'Very small drop before closing can cause valve chatter. Check the blowdown ring or gauge.',
          });
        } else if (actualPopBlowdownPct > 25.0) {
          const extreme = actualPopBlowdownPct > 45.0;
          markField('reseat_pressure', extreme ? 'CRITICAL' : 'WARNING');
          violations.push({
            code: 'EXCESSIVE_BLOWDOWN_REGIME',
            law: 'Reseat Too Low',
            severity: extreme ? 'CRITICAL' : 'WARNING',
            likely_cause: extreme ? 'DATA_OR_GAUGE_ERROR' : 'EITHER_DATA_OR_MECHANICAL',
            message: `Pressure dropped ${actualPopBlowdownPct.toFixed(1)}% before closing (${activePop.toFixed(2)} -> ${reseatP.toFixed(2)} bar), above the normal 25% limit.`,
            guidance: 'Check for a typo in Reseat, a misadjusted ring, or a sticking spindle.',
          });
        }
      }
    } else if (validSet && setP !== null && reseatP >= setP) {
      markField('reseat_pressure', 'CRITICAL');
      violations.push({
        code: 'RESEAT_EXCEEDS_SET_WITHOUT_POP',
        law: 'Reseat Above Set Pressure',
        severity: 'CRITICAL',
        likely_cause: 'DATA_OR_GAUGE_ERROR',
        message: `Reseat (${reseatP.toFixed(2)} bar) is at or above set pressure (${setP.toFixed(2)} bar) with no pop pressure entered.`,
        guidance: 'Check the reseat value and enter the opening pop pressure.',
      });
    }
  }

  // 3. Screw Adjustment vs Pop Pressure
  let popDeltaBar: number | null = null;
  let popDeltaPct: number | null = null;
  let screwDeltaMm: number | null = null;
  let springRateBarMm: number | null = null;
  let springRatePctMm: number | null = null;
  let hookeConsistent: boolean | null = null;

  if (validP1 && validP2 && pop1 !== null && pop2 !== null) {
    popDeltaBar = pop2 - pop1;
    if (validSet && setP !== null) {
      popDeltaPct = (popDeltaBar / setP) * 100;
    }
  }
  if (validH1 && validH2 && hgt1 !== null && hgt2 !== null) {
    screwDeltaMm = hgt2 - hgt1;
  }

  if (
    popDeltaBar !== null &&
    popDeltaPct !== null &&
    screwDeltaMm !== null &&
    pop1 !== null &&
    pop2 !== null &&
    hgt1 !== null &&
    hgt2 !== null &&
    setP !== null
  ) {
    checksRun += 1;
    const absDh = Math.abs(screwDeltaMm);
    const absDpPct = Math.abs(popDeltaPct);

    if (absDh >= 0.05) {
      springRateBarMm = -popDeltaBar / screwDeltaMm;
      springRatePctMm = -popDeltaPct / screwDeltaMm;
    }

    if (absDh < 0.15 || absDpPct < 1.5) {
      hookeConsistent = absDpPct <= 3.5 || absDh >= 0.05;
    } else {
      hookeConsistent = popDeltaBar * screwDeltaMm < 0;
    }

    if (absDh <= 0.05) {
      if (absDpPct > 15.0) {
        markField('pop_2', 'CRITICAL');
        markField('hgt_2', 'WARNING');
        violations.push({
          code: 'UNEXPLAINED_POP_JUMP_NO_ADJUSTMENT',
          law: 'Big Pop Change Without Screw Change',
          severity: 'CRITICAL',
          likely_cause: 'DATA_OR_GAUGE_ERROR',
          message: `Pop changed from ${pop1.toFixed(2)} to ${pop2.toFixed(2)} bar (${popDeltaPct >= 0 ? '+' : ''}${popDeltaPct.toFixed(1)}%), even though screw height stayed at ${hgt1.toFixed(2)} mm.`,
          guidance: 'Check for a typo in Pop 1 or Pop 2, or check if H2 was not re-measured.',
        });
      } else if (absDpPct > 3.5) {
        const firstHighSettled =
          ((pop1 - setP) / setP) * 100 > 3.0 &&
          popDeltaBar < 0 &&
          Math.abs(pop2 - setP) < Math.abs(pop1 - setP);
        markField('pop_2', 'WARNING');
        markField('hgt_2', 'WARNING');
        violations.push({
          code: 'POP_SHIFT_WITHOUT_SCREW_CHANGE',
          law: 'Pop Changed Without Screw Change',
          severity: 'WARNING',
          likely_cause: firstHighSettled ? 'EITHER_DATA_OR_MECHANICAL' : 'DATA_OR_GAUGE_ERROR',
          message: `Pop changed from ${pop1.toFixed(2)} to ${pop2.toFixed(2)} bar (${popDeltaPct >= 0 ? '+' : ''}${popDeltaPct.toFixed(1)}%) with no change in screw height (${hgt1.toFixed(2)} mm).`,
          guidance: firstHighSettled
            ? 'Could be a stuck seat breaking free on 1st pop, or H2 was not re-measured after adjustment.'
            : 'Check if the screw was adjusted without updating H2.',
        });
      }
    } else if (absDh >= 0.15 && absDpPct >= 1.5 && popDeltaBar * screwDeltaMm > 0) {
      const severe = absDh >= 0.25 && absDpPct >= 5.0;
      markField('hgt_2', severe ? 'CRITICAL' : 'WARNING');
      markField('pop_2', severe ? 'CRITICAL' : 'WARNING');
      const msg =
        screwDeltaMm < 0
          ? `Screw was tightened down (${hgt1.toFixed(2)} -> ${hgt2.toFixed(2)} mm), which should raise pressure, but pop dropped (${pop1.toFixed(2)} -> ${pop2.toFixed(2)} bar).`
          : `Screw was backed out (${hgt1.toFixed(2)} -> ${hgt2.toFixed(2)} mm), which should lower pressure, but pop rose (${pop1.toFixed(2)} -> ${pop2.toFixed(2)} bar).`;
      violations.push({
        code: 'HOOKE_LAW_SIGN_INVERSION',
        law: 'Screw vs. Pop Moved Opposite Ways',
        severity: severe ? 'CRITICAL' : 'WARNING',
        likely_cause: 'EITHER_DATA_OR_MECHANICAL',
        message: msg,
        guidance:
          'Check if H1/H2 or Pop1/Pop2 were swapped. If readings are right, inspect for a weak spring or sticking spindle.',
      });
    } else if (absDh >= 0.6 && absDpPct < 0.5) {
      markField('hgt_2', 'WARNING');
      violations.push({
        code: 'UNRESPONSIVE_SCREW_ADJUSTMENT',
        law: 'Screw Turned With No Pressure Change',
        severity: 'WARNING',
        likely_cause: 'EITHER_DATA_OR_MECHANICAL',
        message: `Screw height changed by ${screwDeltaMm >= 0 ? '+' : ''}${screwDeltaMm.toFixed(2)} mm (${hgt1.toFixed(2)} -> ${hgt2.toFixed(2)} mm), but pop pressure stayed almost the same (${pop1.toFixed(2)} -> ${pop2.toFixed(2)} bar).`,
        guidance:
          'Check H2 measurement point, check if Pop 1 was copied to Pop 2, or inspect spring/threads.',
      });
    } else if (
      springRatePctMm !== null &&
      springRatePctMm > 100 &&
      absDh <= 0.5 &&
      absDpPct > 10.0
    ) {
      markField('hgt_2', 'WARNING');
      markField('pop_2', 'WARNING');
      violations.push({
        code: 'IMPLAUSIBLE_SPRING_SENSITIVITY',
        law: 'Too Much Pop Change for Tiny Screw Turn',
        severity: 'WARNING',
        likely_cause: 'DATA_OR_GAUGE_ERROR',
        message: `A tiny ${screwDeltaMm >= 0 ? '+' : ''}${screwDeltaMm.toFixed(2)} mm screw change caused a ${popDeltaPct >= 0 ? '+' : ''}${popDeltaPct.toFixed(1)}% pop jump (${pop1.toFixed(2)} -> ${pop2.toFixed(2)} bar).`,
        guidance: 'Re-check the caliper height and pressure decimal point.',
      });
    }
  }

  if (
    screwDeltaMm !== null &&
    hgt1 !== null &&
    hgt2 !== null &&
    (Math.abs(screwDeltaMm) > 5.0 || Math.abs(((hgt2 - hgt1) / hgt1) * 100) > 35.0)
  ) {
    checksRun += 1;
    markField('hgt_2', 'WARNING');
    violations.push({
      code: 'EXCESSIVE_SCREW_TRAVEL',
      law: 'Very Large Screw Adjustment',
      severity: 'WARNING',
      likely_cause: 'EITHER_DATA_OR_MECHANICAL',
      message: `Screw height changed by ${screwDeltaMm >= 0 ? '+' : ''}${screwDeltaMm.toFixed(2)} mm (${hgt1.toFixed(2)} -> ${hgt2.toFixed(2)} mm) in one test.`,
      guidance:
        'Changes over 5 mm may exceed the spring range — verify the caliper reading or spring size.',
    });
  }

  // 4. 2nd Pop Moved Further Off Target
  if (validSet && validP1 && validP2 && setP !== null && pop1 !== null && pop2 !== null) {
    checksRun += 1;
    const d1 = (Math.abs(pop1 - setP) / setP) * 100;
    const d2 = (Math.abs(pop2 - setP) / setP) * 100;
    if (d2 > 3.5 && d2 > d1 + 2.0) {
      markField('pop_2', 'WARNING');
      violations.push({
        code: 'CALIBRATION_DIVERGENCE',
        law: '2nd Pop Further Off Target',
        severity: 'WARNING',
        likely_cause: 'EITHER_DATA_OR_MECHANICAL',
        message: `2nd pop (${pop2.toFixed(2)} bar) is further from set pressure (${setP.toFixed(2)} bar) than 1st pop (${pop1.toFixed(2)} bar).`,
        guidance: 'Check if the screw was turned the wrong way or if the seat was damaged on 1st pop.',
      });
    }
  }

  // 5. Pop Over 2.5x Set
  if (validSet && setP !== null) {
    checksRun += 1;
    const extreme: string[] = [];
    if (validP1 && pop1 !== null && pop1 > 2.5 * setP) {
      extreme.push(`1st pop = ${pop1.toFixed(2)} bar`);
      markField('pop_1', 'CRITICAL');
    }
    if (validP2 && pop2 !== null && pop2 > 2.5 * setP) {
      extreme.push(`2nd pop = ${pop2.toFixed(2)} bar`);
      markField('pop_2', 'CRITICAL');
    }
    if (extreme.length > 0) {
      violations.push({
        code: 'EXTREME_POP_EXCURSION',
        law: 'Pop Over 2.5x Set Pressure',
        severity: 'CRITICAL',
        likely_cause: 'DATA_OR_GAUGE_ERROR',
        message: `Pop pressure is more than 2.5x set pressure (${setP.toFixed(2)} bar): ${extreme.join(', ')}.`,
        guidance: 'Check for a missing decimal point or wrong unit (psi vs bar).',
      });
    }
  }

  // 6. Outlet Smaller Than Inlet
  if (inletIn !== null && outletIn !== null && inletIn > 0 && outletIn > 0) {
    checksRun += 1;
    if (outletIn < inletIn - 1e-6) {
      markField('valve_size', 'CRITICAL');
      violations.push({
        code: 'CONTRACTED_VALVE_GEOMETRY',
        law: 'Outlet Smaller Than Inlet',
        severity: 'CRITICAL',
        likely_cause: 'DATA_OR_GAUGE_ERROR',
        message: `Outlet size (${outletIn} in) is smaller than inlet size (${inletIn} in).`,
        guidance:
          'Relief valve outlets must be equal to or larger than the inlet. Check if sizes were reversed.',
      });
    }
  }

  // 7. Fail Flag Mismatch & Height Shift Since Last Visit
  if (input.pop1FailFlag && validP1 && validSet && pop1 !== null && setP !== null) {
    checksRun += 1;
    if ((Math.abs(pop1 - setP) / setP) * 100 <= 3.0) {
      markField('pop_1', 'WARNING');
      violations.push({
        code: 'CONTRADICTORY_FAIL_FLAG',
        law: 'Fail Box Checked With Good Pop',
        severity: 'WARNING',
        likely_cause: 'DATA_OR_GAUGE_ERROR',
        message: `'1st Pop Failed to Lift' is checked, but a normal 1st pop (${pop1.toFixed(2)} bar) was entered.`,
        guidance: 'Uncheck the fail box or clear the 1st pop number.',
      });
    }
  }

  if (validH1 && hgt1 !== null && prevHgt2 !== null && prevHgt2 > 0) {
    checksRun += 1;
    const creep = hgt1 - prevHgt2;
    if (Math.abs(creep) > 3.0) {
      markField('hgt_1', 'WARNING');
      violations.push({
        code: 'EXTREME_IN_SERVICE_CREEP',
        law: 'Large Height Shift Since Last Visit',
        severity: 'WARNING',
        likely_cause: 'EITHER_DATA_OR_MECHANICAL',
        message: `Arrival height H1 (${hgt1.toFixed(2)} mm) changed by ${creep >= 0 ? '+' : ''}${creep.toFixed(2)} mm compared to last visit's H2 (${prevHgt2.toFixed(2)} mm).`,
        guidance:
          'Check if height was measured from a different spot, or if the screw/spring was changed.',
      });
    }
  }

  const orificeAreaMm2 = estimateOrificeAreaMm2(orificeCode, inletIn);
  const springPreloadKn =
    orificeAreaMm2 !== null && validSet && setP !== null
      ? (setP * 0.1 * orificeAreaMm2) / 1000
      : null;

  const residuals: PhysicsResidualsOut = {
    active_pop_pressure_bar: roundOpt(activePop, 4),
    pop_to_reseat_margin_bar: roundOpt(popToReseatMarginBar, 4),
    actual_pop_blowdown_pct: roundOpt(actualPopBlowdownPct, 4),
    pop_adjustment_delta_bar: roundOpt(popDeltaBar, 4),
    pop_adjustment_delta_pct: roundOpt(popDeltaPct, 4),
    screw_adjustment_delta_mm: roundOpt(screwDeltaMm, 4),
    effective_spring_rate_bar_per_mm: roundOpt(springRateBarMm, 4),
    effective_spring_rate_pct_per_mm: roundOpt(springRatePctMm, 4),
    hooke_law_consistent: hookeConsistent,
    estimated_orifice_area_mm2: roundOpt(orificeAreaMm2, 2),
    estimated_spring_preload_kn: roundOpt(springPreloadKn, 3),
  };

  const critCount = violations.filter((v) => v.severity === 'CRITICAL').length;
  const warnCount = violations.filter((v) => v.severity === 'WARNING').length;

  const status: PhysicsPlausibilityOut['status'] =
    critCount > 0 ? 'IMPLAUSIBLE' : warnCount > 0 ? 'SUSPICIOUS' : 'PLAUSIBLE';
  const validityImpact: PhysicsPlausibilityOut['validity_impact'] =
    critCount > 0 ? 'INVALID' : warnCount > 0 ? 'PROVISIONAL' : 'VALID';

  const governingViolations =
    critCount > 0 ? violations.filter((v) => v.severity === 'CRITICAL') : violations;
  const causeSet = new Set(governingViolations.map((v) => v.likely_cause));
  let primaryAttribution: PhysicsPlausibilityOut['primary_attribution'] = 'NONE';
  if (causeSet.size === 1) {
    const [only] = [...causeSet];
    primaryAttribution = only;
  } else if (causeSet.size > 1) {
    primaryAttribution = 'EITHER_DATA_OR_MECHANICAL';
  }

  let summaryText = 'Readings match normal valve behavior.';
  if (status === 'IMPLAUSIBLE') {
    summaryText =
      primaryAttribution === 'DATA_OR_GAUGE_ERROR'
        ? 'One or more readings do not make physical sense — likely a typing or gauge mistake.'
        : 'Readings conflict with normal valve mechanics — check entries first, then inspect the valve.';
  } else if (status === 'SUSPICIOUS') {
    summaryText =
      primaryAttribution === 'DATA_OR_GAUGE_ERROR'
        ? 'Unusual reading detected — double-check the numbers entered.'
        : primaryAttribution === 'MECHANICAL_FAULT'
          ? 'Narrow blowdown detected — check for possible valve chatter.'
          : 'Unusual reading — check if an adjustment was unrecorded or if the seat/spring stuck.';
  }

  return {
    summary: {
      status,
      validity_impact: validityImpact,
      primary_attribution: primaryAttribution,
      checks_run: checksRun,
      summary: summaryText,
      violations,
      residuals,
    },
    flaggedFields,
  };
}
