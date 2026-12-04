from __future__ import annotations

import math
from dataclasses import asdict, dataclass
from typing import Any, Literal

PhysicsStatus = Literal["PLAUSIBLE", "SUSPICIOUS", "IMPLAUSIBLE"]
PhysicsSeverity = Literal["CRITICAL", "WARNING"]
PhysicsAttribution = Literal[
    "NONE",
    "DATA_OR_GAUGE_ERROR",
    "MECHANICAL_FAULT",
    "EITHER_DATA_OR_MECHANICAL",
]
ValidityImpact = Literal["VALID", "PROVISIONAL", "INVALID"]

API_526_ORIFICE_AREA_IN2: dict[str, float] = {
    "D": 0.110,
    "E": 0.196,
    "F": 0.307,
    "G": 0.503,
    "H": 0.785,
    "J": 1.287,
    "K": 1.838,
    "L": 2.853,
    "M": 3.600,
    "N": 4.340,
    "P": 6.380,
    "Q": 11.050,
    "R": 16.000,
    "T": 26.000,
}

IN2_TO_MM2 = 645.16


def _clean_float(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        f = float(val)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(f) or math.isinf(f) else f


def _round_opt(val: float | None, digits: int = 4) -> float | None:
    if val is None or math.isnan(val) or math.isinf(val):
        return None
    return round(float(val), digits)


@dataclass(frozen=True)
class PhysicsViolation:
    code: str
    law: str
    severity: PhysicsSeverity
    likely_cause: Literal[
        "DATA_OR_GAUGE_ERROR",
        "MECHANICAL_FAULT",
        "EITHER_DATA_OR_MECHANICAL",
    ]
    message: str
    guidance: str


@dataclass(frozen=True)
class PhysicsResiduals:
    active_pop_pressure_bar: float | None
    pop_to_reseat_margin_bar: float | None
    actual_pop_blowdown_pct: float | None
    pop_adjustment_delta_bar: float | None
    pop_adjustment_delta_pct: float | None
    screw_adjustment_delta_mm: float | None
    effective_spring_rate_bar_per_mm: float | None
    effective_spring_rate_pct_per_mm: float | None
    hooke_law_consistent: bool | None
    estimated_orifice_area_mm2: float | None
    estimated_spring_preload_kn: float | None


@dataclass(frozen=True)
class PhysicsPlausibilitySummary:
    """Plain-language PRV physics check for bench-test readings."""

    status: PhysicsStatus
    validity_impact: ValidityImpact
    primary_attribution: PhysicsAttribution
    checks_run: int
    summary: str
    violations: list[PhysicsViolation]
    residuals: PhysicsResiduals

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _estimate_orifice_area_mm2(
    orifice_code: str | None,
    inlet_size_in: float | None,
) -> float | None:
    code = (orifice_code or "").strip().upper()
    if code in API_526_ORIFICE_AREA_IN2:
        return API_526_ORIFICE_AREA_IN2[code] * IN2_TO_MM2
    if inlet_size_in is not None and inlet_size_in > 0:
        throat_diam_in = 0.55 * inlet_size_in
        area_in2 = math.pi * (throat_diam_in * 0.5) ** 2
        return area_in2 * IN2_TO_MM2
    return None


def evaluate_physics_plausibility(feature_row: dict[str, Any]) -> PhysicsPlausibilitySummary:
    """Check whether bench-test pressures, reseat, and screw adjustments make physical sense."""
    violations: list[PhysicsViolation] = []
    checks_run = 0

    set_p = _clean_float(feature_row.get("set_pressure"))
    pop_1 = _clean_float(feature_row.get("pop_1"))
    pop_2 = _clean_float(feature_row.get("pop_2"))
    hgt_1 = _clean_float(feature_row.get("hgt_1"))
    hgt_2 = _clean_float(feature_row.get("hgt_2"))
    blowdown_pct = _clean_float(feature_row.get("blowdown_pct"))
    inlet_in = _clean_float(feature_row.get("inlet_size_in"))
    outlet_in = _clean_float(feature_row.get("outlet_size_in"))
    creep_mm = _clean_float(feature_row.get("in_service_height_creep_mm"))
    lift_change_pct = _clean_float(feature_row.get("lift_change_pct"))
    orifice_code = str(feature_row.get("orifice_code") or "NONE")

    p1_fail_flag = bool(int(_clean_float(feature_row.get("pop_1_text_fail_flag")) or 0))

    reseat_p = _clean_float(feature_row.get("reseat_pressure"))
    if reseat_p is None and set_p is not None and set_p > 0 and blowdown_pct is not None:
        reseat_p = set_p * (1.0 - blowdown_pct / 100.0)

    # 1. Positive values check
    checks_run += 1
    non_pos_fields: list[str] = []
    for label, val in (
        ("Set pressure", set_p),
        ("1st pop", pop_1),
        ("2nd pop", pop_2),
        ("Reseat", reseat_p),
        ("1st height", hgt_1),
        ("2nd height", hgt_2),
    ):
        if val is not None and val <= 0.0:
            non_pos_fields.append(f"{label} ({val:g})")

    if non_pos_fields:
        violations.append(
            PhysicsViolation(
                code="NON_POSITIVE_MEASUREMENT",
                law="Zero or Negative Value",
                severity="CRITICAL",
                likely_cause="DATA_OR_GAUGE_ERROR",
                message=f"Values must be greater than zero: {', '.join(non_pos_fields)}.",
                guidance="Fix the zero or negative number.",
            )
        )

    valid_set = set_p is not None and set_p > 0.0
    valid_p1 = pop_1 is not None and pop_1 > 0.0
    valid_p2 = pop_2 is not None and pop_2 > 0.0
    valid_reseat = reseat_p is not None and reseat_p > 0.0
    valid_h1 = hgt_1 is not None and hgt_1 > 0.0
    valid_h2 = hgt_2 is not None and hgt_2 > 0.0

    active_pop: float | None = pop_2 if valid_p2 else (pop_1 if valid_p1 else None)
    pop_to_reseat_margin_bar: float | None = None
    actual_pop_blowdown_pct: float | None = None

    # 2. Reseat vs Pop Pressure
    if valid_reseat and reseat_p is not None:
        checks_run += 1
        if active_pop is not None:
            pop_to_reseat_margin_bar = active_pop - reseat_p
            actual_pop_blowdown_pct = ((active_pop - reseat_p) / active_pop) * 100.0

            if reseat_p >= active_pop:
                violations.append(
                    PhysicsViolation(
                        code="RESEAT_EXCEEDS_POP",
                        law="Reseat Higher Than Pop",
                        severity="CRITICAL",
                        likely_cause="DATA_OR_GAUGE_ERROR",
                        message=(
                            f"Reseat ({reseat_p:.2f} bar) cannot be equal to or higher than "
                            f"pop pressure ({active_pop:.2f} bar)."
                        ),
                        guidance=(
                            "A relief valve must close at a lower pressure than it opens. "
                            "Check if Pop and Reseat were swapped or misread."
                        ),
                    )
                )
            else:
                if valid_set and set_p is not None and reseat_p >= set_p:
                    violations.append(
                        PhysicsViolation(
                            code="RESEAT_ABOVE_NOMINAL_SET",
                            law="Reseat Above Set Pressure",
                            severity="WARNING",
                            likely_cause="EITHER_DATA_OR_MECHANICAL",
                            message=(
                                f"Reseat ({reseat_p:.2f} bar) is below pop ({active_pop:.2f} bar), "
                                f"but still at or above set pressure ({set_p:.2f} bar)."
                            ),
                            guidance="Adjust the valve down to set pressure or re-check the reseat reading.",
                        )
                    )

                if actual_pop_blowdown_pct < 2.0 and active_pop >= 2.0:
                    violations.append(
                        PhysicsViolation(
                            code="CHATTER_RISK_NARROW_BLOWDOWN",
                            law="Reseat Too Close to Pop",
                            severity="WARNING",
                            likely_cause="MECHANICAL_FAULT",
                            message=(
                                f"Reseat ({reseat_p:.2f} bar) is within {actual_pop_blowdown_pct:.1f}% "
                                f"of pop ({active_pop:.2f} bar), which is too narrow (<2%)."
                            ),
                            guidance="Very small drop before closing can cause valve chatter. Check the blowdown ring or gauge.",
                        )
                    )
                elif actual_pop_blowdown_pct > 25.0:
                    is_extreme_bd = actual_pop_blowdown_pct > 45.0
                    violations.append(
                        PhysicsViolation(
                            code="EXCESSIVE_BLOWDOWN_REGIME",
                            law="Reseat Too Low",
                            severity="CRITICAL" if is_extreme_bd else "WARNING",
                            likely_cause="DATA_OR_GAUGE_ERROR"
                            if is_extreme_bd
                            else "EITHER_DATA_OR_MECHANICAL",
                            message=(
                                f"Pressure dropped {actual_pop_blowdown_pct:.1f}% before closing "
                                f"({active_pop:.2f} -> {reseat_p:.2f} bar), above the normal 25% limit."
                            ),
                            guidance="Check for a typo in Reseat, a misadjusted ring, or a sticking spindle.",
                        )
                    )
        elif valid_set and set_p is not None and reseat_p >= set_p:
            violations.append(
                PhysicsViolation(
                    code="RESEAT_EXCEEDS_SET_WITHOUT_POP",
                    law="Reseat Above Set Pressure",
                    severity="CRITICAL",
                    likely_cause="DATA_OR_GAUGE_ERROR",
                    message=(
                        f"Reseat ({reseat_p:.2f} bar) is at or above set pressure ({set_p:.2f} bar) "
                        "with no pop pressure entered."
                    ),
                    guidance="Check the reseat value and enter the opening pop pressure.",
                )
            )

    # 3. Screw Adjustment vs Pop Pressure
    pop_delta_bar: float | None = None
    pop_delta_pct: float | None = None
    screw_delta_mm: float | None = None
    spring_rate_bar_mm: float | None = None
    spring_rate_pct_mm: float | None = None
    hooke_consistent: bool | None = None

    if valid_p1 and valid_p2 and pop_1 is not None and pop_2 is not None:
        pop_delta_bar = pop_2 - pop_1
        if valid_set and set_p is not None:
            pop_delta_pct = (pop_delta_bar / set_p) * 100.0

    if valid_h1 and valid_h2 and hgt_1 is not None and hgt_2 is not None:
        screw_delta_mm = hgt_2 - hgt_1

    if (
        pop_delta_bar is not None
        and pop_delta_pct is not None
        and screw_delta_mm is not None
        and pop_1 is not None
        and pop_2 is not None
        and hgt_1 is not None
        and hgt_2 is not None
        and set_p is not None
    ):
        checks_run += 1
        abs_dh = abs(screw_delta_mm)
        abs_dp_pct = abs(pop_delta_pct)

        if abs_dh >= 0.05:
            spring_rate_bar_mm = -pop_delta_bar / screw_delta_mm
            spring_rate_pct_mm = -pop_delta_pct / screw_delta_mm

        if abs_dh < 0.15 or abs_dp_pct < 1.5:
            hooke_consistent = abs_dp_pct <= 3.5 or abs_dh >= 0.05
        else:
            hooke_consistent = (pop_delta_bar * screw_delta_mm) < 0.0

        if abs_dh <= 0.05:
            if abs_dp_pct > 15.0:
                violations.append(
                    PhysicsViolation(
                        code="UNEXPLAINED_POP_JUMP_NO_ADJUSTMENT",
                        law="Big Pop Change Without Screw Change",
                        severity="CRITICAL",
                        likely_cause="DATA_OR_GAUGE_ERROR",
                        message=(
                            f"Pop changed from {pop_1:.2f} to {pop_2:.2f} bar ({pop_delta_pct:+.1f}%), "
                            f"even though screw height stayed at {hgt_1:.2f} mm."
                        ),
                        guidance="Check for a typo in Pop 1 or Pop 2, or check if H2 was not re-measured.",
                    )
                )
            elif abs_dp_pct > 3.5:
                first_high_and_settled = (
                    (pop_1 - set_p) / set_p * 100.0 > 3.0
                    and pop_delta_bar < 0.0
                    and abs(pop_2 - set_p) < abs(pop_1 - set_p)
                )
                violations.append(
                    PhysicsViolation(
                        code="POP_SHIFT_WITHOUT_SCREW_CHANGE",
                        law="Pop Changed Without Screw Change",
                        severity="WARNING",
                        likely_cause="EITHER_DATA_OR_MECHANICAL"
                        if first_high_and_settled
                        else "DATA_OR_GAUGE_ERROR",
                        message=(
                            f"Pop changed from {pop_1:.2f} to {pop_2:.2f} bar ({pop_delta_pct:+.1f}%) "
                            f"with no change in screw height ({hgt_1:.2f} mm)."
                        ),
                        guidance=(
                            "Could be a stuck seat breaking free on 1st pop, or H2 was not re-measured after adjustment."
                            if first_high_and_settled
                            else "Check if the screw was adjusted without updating H2."
                        ),
                    )
                )
        elif abs_dh >= 0.15 and abs_dp_pct >= 1.5 and (pop_delta_bar * screw_delta_mm) > 0.0:
            is_severe_inv = abs_dh >= 0.25 and abs_dp_pct >= 5.0
            msg = (
                f"Screw was tightened down ({hgt_1:.2f} -> {hgt_2:.2f} mm), which should raise pressure, "
                f"but pop dropped ({pop_1:.2f} -> {pop_2:.2f} bar)."
                if screw_delta_mm < 0.0
                else (
                    f"Screw was backed out ({hgt_1:.2f} -> {hgt_2:.2f} mm), which should lower pressure, "
                    f"but pop rose ({pop_1:.2f} -> {pop_2:.2f} bar)."
                )
            )
            violations.append(
                PhysicsViolation(
                    code="HOOKE_LAW_SIGN_INVERSION",
                    law="Screw vs. Pop Moved Opposite Ways",
                    severity="CRITICAL" if is_severe_inv else "WARNING",
                    likely_cause="EITHER_DATA_OR_MECHANICAL",
                    message=msg,
                    guidance=(
                        "Check if H1/H2 or Pop1/Pop2 were swapped. If readings are right, "
                        "inspect for a weak spring or sticking spindle."
                    ),
                )
            )
        elif abs_dh >= 0.60 and abs_dp_pct < 0.5:
            violations.append(
                PhysicsViolation(
                    code="UNRESPONSIVE_SCREW_ADJUSTMENT",
                    law="Screw Turned With No Pressure Change",
                    severity="WARNING",
                    likely_cause="EITHER_DATA_OR_MECHANICAL",
                    message=(
                        f"Screw height changed by {screw_delta_mm:+.2f} mm ({hgt_1:.2f} -> {hgt_2:.2f} mm), "
                        f"but pop pressure stayed almost the same ({pop_1:.2f} -> {pop_2:.2f} bar)."
                    ),
                    guidance="Check H2 measurement point, check if Pop 1 was copied to Pop 2, or inspect spring/threads.",
                )
            )
        elif (
            spring_rate_pct_mm is not None
            and spring_rate_pct_mm > 100.0
            and abs_dh <= 0.50
            and abs_dp_pct > 10.0
        ):
            violations.append(
                PhysicsViolation(
                    code="IMPLAUSIBLE_SPRING_SENSITIVITY",
                    law="Too Much Pop Change for Tiny Screw Turn",
                    severity="WARNING",
                    likely_cause="DATA_OR_GAUGE_ERROR",
                    message=(
                        f"A tiny {screw_delta_mm:+.2f} mm screw change caused a {pop_delta_pct:+.1f}% "
                        f"pop jump ({pop_1:.2f} -> {pop_2:.2f} bar)."
                    ),
                    guidance="Re-check the caliper height and pressure decimal point.",
                )
            )

    if screw_delta_mm is not None and (
        abs(screw_delta_mm) > 5.0
        or (lift_change_pct is not None and abs(lift_change_pct) > 35.0)
    ):
        checks_run += 1
        violations.append(
            PhysicsViolation(
                code="EXCESSIVE_SCREW_TRAVEL",
                law="Very Large Screw Adjustment",
                severity="WARNING",
                likely_cause="EITHER_DATA_OR_MECHANICAL",
                message=(
                    f"Screw height changed by {screw_delta_mm:+.2f} mm ({hgt_1:.2f} -> {hgt_2:.2f} mm) in one test."
                ),
                guidance="Changes over 5 mm may exceed the spring range — verify the caliper reading or spring size.",
            )
        )

    # 4. 2nd Pop Moved Further Off Set Pressure
    if valid_set and valid_p1 and valid_p2 and set_p is not None and pop_1 is not None and pop_2 is not None:
        checks_run += 1
        drift_1_abs = abs(pop_1 - set_p) / set_p * 100.0
        drift_2_abs = abs(pop_2 - set_p) / set_p * 100.0
        if drift_2_abs > 3.5 and drift_2_abs > drift_1_abs + 2.0:
            violations.append(
                PhysicsViolation(
                    code="CALIBRATION_DIVERGENCE",
                    law="2nd Pop Further Off Target",
                    severity="WARNING",
                    likely_cause="EITHER_DATA_OR_MECHANICAL",
                    message=(
                        f"2nd pop ({pop_2:.2f} bar) is further from set pressure ({set_p:.2f} bar) "
                        f"than 1st pop ({pop_1:.2f} bar)."
                    ),
                    guidance="Check if the screw was turned the wrong way or if the seat was damaged on 1st pop.",
                )
            )

    # 5. Pop Pressure > 2.5x Set Pressure
    if valid_set and set_p is not None:
        checks_run += 1
        extreme_pops: list[str] = []
        if valid_p1 and pop_1 is not None and pop_1 > 2.5 * set_p:
            extreme_pops.append(f"1st pop = {pop_1:.2f} bar")
        if valid_p2 and pop_2 is not None and pop_2 > 2.5 * set_p:
            extreme_pops.append(f"2nd pop = {pop_2:.2f} bar")
        if extreme_pops:
            violations.append(
                PhysicsViolation(
                    code="EXTREME_POP_EXCURSION",
                    law="Pop Over 2.5x Set Pressure",
                    severity="CRITICAL",
                    likely_cause="DATA_OR_GAUGE_ERROR",
                    message=(
                        f"Pop pressure is more than 2.5x set pressure ({set_p:.2f} bar): "
                        f"{', '.join(extreme_pops)}."
                    ),
                    guidance="Check for a missing decimal point or wrong unit (psi vs bar).",
                )
            )

    # 6. Outlet Smaller Than Inlet
    if inlet_in is not None and outlet_in is not None and inlet_in > 0 and outlet_in > 0:
        checks_run += 1
        if outlet_in < inlet_in - 1e-6:
            violations.append(
                PhysicsViolation(
                    code="CONTRACTED_VALVE_GEOMETRY",
                    law="Outlet Smaller Than Inlet",
                    severity="CRITICAL",
                    likely_cause="DATA_OR_GAUGE_ERROR",
                    message=f"Outlet size ({outlet_in:g} in) is smaller than inlet size ({inlet_in:g} in).",
                    guidance="Relief valve outlets must be equal to or larger than the inlet. Check if sizes were reversed.",
                )
            )

    # 7. Fail Flag Mismatch & Large Height Shift Between Visits
    if p1_fail_flag and valid_p1 and valid_set and pop_1 is not None and set_p is not None:
        checks_run += 1
        if abs(pop_1 - set_p) / set_p * 100.0 <= 3.0:
            violations.append(
                PhysicsViolation(
                    code="CONTRADICTORY_FAIL_FLAG",
                    law="Fail Box Checked With Good Pop",
                    severity="WARNING",
                    likely_cause="DATA_OR_GAUGE_ERROR",
                    message=(
                        f"'1st Pop Failed to Lift' is checked, but a normal 1st pop ({pop_1:.2f} bar) was entered."
                    ),
                    guidance="Uncheck the fail box or clear the 1st pop number.",
                )
            )

    if creep_mm is not None:
        checks_run += 1
        if abs(creep_mm) > 3.0:
            violations.append(
                PhysicsViolation(
                    code="EXTREME_IN_SERVICE_CREEP",
                    law="Large Height Shift Since Last Visit",
                    severity="WARNING",
                    likely_cause="EITHER_DATA_OR_MECHANICAL",
                    message=(
                        f"Arrival height H1 changed by {creep_mm:+.2f} mm compared to last visit's H2."
                    ),
                    guidance="Check if height was measured from a different spot, or if the screw/spring was changed.",
                )
            )

    orifice_area_mm2 = _estimate_orifice_area_mm2(orifice_code, inlet_in)
    spring_preload_kn: float | None = None
    if orifice_area_mm2 is not None and valid_set and set_p is not None:
        spring_preload_kn = (set_p * 0.1 * orifice_area_mm2) / 1000.0

    residuals = PhysicsResiduals(
        active_pop_pressure_bar=_round_opt(active_pop, 4),
        pop_to_reseat_margin_bar=_round_opt(pop_to_reseat_margin_bar, 4),
        actual_pop_blowdown_pct=_round_opt(actual_pop_blowdown_pct, 4),
        pop_adjustment_delta_bar=_round_opt(pop_delta_bar, 4),
        pop_adjustment_delta_pct=_round_opt(pop_delta_pct, 4),
        screw_adjustment_delta_mm=_round_opt(screw_delta_mm, 4),
        effective_spring_rate_bar_per_mm=_round_opt(spring_rate_bar_mm, 4),
        effective_spring_rate_pct_per_mm=_round_opt(spring_rate_pct_mm, 4),
        hooke_law_consistent=hooke_consistent,
        estimated_orifice_area_mm2=_round_opt(orifice_area_mm2, 2),
        estimated_spring_preload_kn=_round_opt(spring_preload_kn, 3),
    )

    crit_count = sum(1 for v in violations if v.severity == "CRITICAL")
    warn_count = sum(1 for v in violations if v.severity == "WARNING")

    if crit_count > 0:
        status: PhysicsStatus = "IMPLAUSIBLE"
        validity_impact: ValidityImpact = "INVALID"
    elif warn_count > 0:
        status = "SUSPICIOUS"
        validity_impact = "PROVISIONAL"
    else:
        status = "PLAUSIBLE"
        validity_impact = "VALID"

    governing_violations = (
        [v for v in violations if v.severity == "CRITICAL"] if crit_count > 0 else violations
    )
    causes = {v.likely_cause for v in governing_violations}
    if not causes:
        primary_attr: PhysicsAttribution = "NONE"
    elif causes == {"DATA_OR_GAUGE_ERROR"}:
        primary_attr = "DATA_OR_GAUGE_ERROR"
    elif causes == {"MECHANICAL_FAULT"}:
        primary_attr = "MECHANICAL_FAULT"
    else:
        primary_attr = "EITHER_DATA_OR_MECHANICAL"

    if status == "PLAUSIBLE":
        summary_text = "Readings match normal valve behavior."
    elif status == "IMPLAUSIBLE":
        summary_text = (
            "One or more readings do not make physical sense — likely a typing or gauge mistake."
            if primary_attr == "DATA_OR_GAUGE_ERROR"
            else "Readings conflict with normal valve mechanics — check entries first, then inspect the valve."
        )
    else:
        summary_text = (
            "Unusual reading detected — double-check the numbers entered."
            if primary_attr == "DATA_OR_GAUGE_ERROR"
            else (
                "Narrow blowdown detected — check for possible valve chatter."
                if primary_attr == "MECHANICAL_FAULT"
                else "Unusual reading — check if an adjustment was unrecorded or if the seat/spring stuck."
            )
        )

    return PhysicsPlausibilitySummary(
        status=status,
        validity_impact=validity_impact,
        primary_attribution=primary_attr,
        checks_run=checks_run,
        summary=summary_text,
        violations=violations,
        residuals=residuals,
    )
