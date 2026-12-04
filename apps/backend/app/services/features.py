from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any

import numpy as np
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Valve, ValveTestRecord, WorkshopVisit

BENCH_FEATURES: list[str] = [
    "inlet_size_in",
    "outlet_size_in",
    "area_expansion_ratio",
    "orifice_code",
    "make_norm",
    "set_pressure",
    "pop_1",
    "pop_2",
    "hgt_1",
    "hgt_2",
    "first_pop_drift_pct",
    "abs_first_pop_drift_pct",
    "second_pop_drift_pct",
    "pop_repeatability_pct",
    "blowdown_pct",
    "height_delta_mm",
    "lift_change_pct",
    "out_of_tol_3pct_flag",
    "pop_1_text_fail_flag",
    "pop_2_text_fail_flag",
    "hgt_2_text_fail_flag",
    "visit_number",
    "drift_change_vs_prev_pct",
    "in_service_height_creep_mm",
    "interval_days",
]

CAT_COLS: list[str] = ["orifice_code", "make_norm"]
NUMERIC_COLS: list[str] = [f for f in BENCH_FEATURES if f not in CAT_COLS]
MODEL_D_FEATURES: list[str] = BENCH_FEATURES + ["is_failed_visit"]


@dataclass(frozen=True)
class BenchTestInput:
    """Normalized bench-test inputs for a single workshop visit."""

    set_pressure: float | None
    pop_1: float | None = None
    pop_2: float | None = None
    reseat_pressure: float | None = None
    hgt_1: float | None = None
    hgt_2: float | None = None
    pop_1_text_fail_flag: bool = False
    pop_2_text_fail_flag: bool = False
    hgt_2_text_fail_flag: bool = False
    remarks: str | None = None
    test_date: datetime | date | None = None
    visit_number: int = 1


@dataclass(frozen=True)
class PreviousVisitContext:
    """Prior visit measurements used to compute longitudinal creep/drift deltas."""

    abs_first_pop_drift_pct: float | None = None
    hgt_2: float | None = None
    test_date: datetime | date | None = None


def _to_float(val: float | int | Decimal | None) -> float:
    if val is None:
        return float("nan")
    f = float(val)
    return float("nan") if math.isnan(f) or math.isinf(f) else f


def _to_utc_date(val: datetime | date | None) -> date | None:
    if val is None:
        return None
    if isinstance(val, datetime):
        if val.tzinfo is not None:
            return val.astimezone(timezone.utc).date()
        return val.date()
    return val


def normalize_make(raw_make: Any) -> str:
    if raw_make is None:
        return "UNKNOWN"
    s = re.sub(r"\s+", " ", str(raw_make).strip().upper())
    if not s or s in {"NAN", "NONE", "N/A", "NIL", "NULL"}:
        return "UNKNOWN"
    if s in {"AND. G.", "ANDERSON G.", "ANDERSON GREENWOOD"}:
        return "ANDERSON GREENWOOD"
    if s == "BROADY HULL-UK":
        return "BROADY"
    return s


def parse_valve_size(
    raw_size: Any,
    orifice_override: str | None = None,
) -> tuple[float, float, str]:
    """Parse raw valve size string into (inlet_in, outlet_in, orifice_code).

    Mirrors scripts/clean_ivlmf_dataset.py::parse_valve_size exactly.
    """
    override = (
        orifice_override.strip().upper()
        if orifice_override and orifice_override.strip().upper() not in {"", "NONE", "NAN"}
        else None
    )
    if raw_size is None:
        return float("nan"), float("nan"), override or "NONE"

    s = str(raw_size).strip().upper().replace('"', "").replace(" ", "")
    if not s or s in {"NAN", "NONE", "N/A", "NIL"}:
        return float("nan"), float("nan"), override or "NONE"

    api_match = re.match(r"^(\d+(?:\.\d+)?)([D-T])(\d+(?:\.\d+)?)$", s)
    if api_match:
        return float(api_match.group(1)), float(api_match.group(3)), api_match.group(2)

    dn_match = re.match(r"^DN(\d+)$", s)
    if dn_match:
        inches = round(float(dn_match.group(1)) / 25.4, 2)
        return inches, inches, override or "NONE"

    if "X" in s:
        left, right = s.split("X", 1)
        try:
            inlet = (
                float(left.split("/")[0]) / float(left.split("/")[1])
                if "/" in left
                else float(left)
            )
            outlet = (
                float(right.split("/")[0]) / float(right.split("/")[1])
                if "/" in right
                else float(right)
            )
            return inlet, outlet, override or "NONE"
        except (ValueError, ZeroDivisionError):
            return float("nan"), float("nan"), override or "NONE"

    if s == "11/2":
        return 1.5, 1.5, override or "NONE"

    if "/" in s:
        try:
            num, den = s.split("/", 1)
            val = float(num) / float(den)
            return val, val, override or "NONE"
        except (ValueError, ZeroDivisionError):
            return float("nan"), float("nan"), override or "NONE"

    try:
        val = float(s)
        return val, val, override or "NONE"
    except ValueError:
        return float("nan"), float("nan"), override or "NONE"


def compute_feature_row(
    *,
    valve_size: str | None,
    orifice_designation: str | None,
    manufacturer: str | None,
    test_input: BenchTestInput,
    prev_context: PreviousVisitContext | None = None,
) -> dict[str, Any]:
    """Compute the exact 26-feature dictionary expected by ONNX & scikit-learn models."""
    inlet_in, outlet_in, orifice_code = parse_valve_size(valve_size, orifice_designation)
    if not math.isnan(inlet_in) and not math.isnan(outlet_in) and inlet_in > 0:
        area_expansion_ratio = (outlet_in / inlet_in) ** 2
    else:
        area_expansion_ratio = float("nan")

    make_norm = normalize_make(manufacturer)

    set_p = _to_float(test_input.set_pressure)
    pop_1 = _to_float(test_input.pop_1)
    pop_2 = _to_float(test_input.pop_2)
    reseat_p = _to_float(test_input.reseat_pressure)
    hgt_1 = _to_float(test_input.hgt_1)
    hgt_2 = _to_float(test_input.hgt_2)

    valid_set_p = not math.isnan(set_p) and set_p > 0.0

    first_pop_drift_pct = (
        ((pop_1 - set_p) / set_p) * 100.0
        if valid_set_p and not math.isnan(pop_1)
        else float("nan")
    )
    abs_first_pop_drift_pct = (
        abs(first_pop_drift_pct) if not math.isnan(first_pop_drift_pct) else float("nan")
    )
    second_pop_drift_pct = (
        ((pop_2 - set_p) / set_p) * 100.0
        if valid_set_p and not math.isnan(pop_2)
        else float("nan")
    )
    pop_repeatability_pct = (
        (abs(pop_2 - pop_1) / set_p) * 100.0
        if valid_set_p and not math.isnan(pop_1) and not math.isnan(pop_2)
        else float("nan")
    )
    blowdown_pct = (
        ((set_p - reseat_p) / set_p) * 100.0
        if valid_set_p and not math.isnan(reseat_p)
        else float("nan")
    )
    height_delta_mm = (
        hgt_2 - hgt_1 if not math.isnan(hgt_1) and not math.isnan(hgt_2) else float("nan")
    )
    lift_change_pct = (
        ((hgt_2 - hgt_1) / hgt_1) * 100.0
        if not math.isnan(hgt_1) and not math.isnan(hgt_2) and hgt_1 > 0.0
        else float("nan")
    )
    out_of_tol_3pct_flag = (
        1 if (not math.isnan(abs_first_pop_drift_pct) and abs_first_pop_drift_pct > 3.0) else 0
    )

    p1_fail = 1 if test_input.pop_1_text_fail_flag else 0
    p2_fail = 1 if test_input.pop_2_text_fail_flag else 0
    h2_fail = 1 if test_input.hgt_2_text_fail_flag else 0

    remark_upper = str(test_input.remarks or "").strip().upper()
    is_failed_visit = (
        1
        if (
            any(k in remark_upper for k in ("FAILED", "BAD"))
            or p1_fail == 1
            or h2_fail == 1
        )
        else 0
    )

    # Longitudinal deltas vs previous visit (NaN on visit 1 / cold-start valves)
    drift_change_vs_prev_pct = float("nan")
    in_service_height_creep_mm = float("nan")
    interval_days = float("nan")

    if prev_context is not None:
        prev_drift = _to_float(prev_context.abs_first_pop_drift_pct)
        if not math.isnan(abs_first_pop_drift_pct) and not math.isnan(prev_drift):
            drift_change_vs_prev_pct = abs_first_pop_drift_pct - prev_drift

        prev_h2 = _to_float(prev_context.hgt_2)
        if not math.isnan(hgt_1) and not math.isnan(prev_h2):
            in_service_height_creep_mm = hgt_1 - prev_h2

        cur_date = _to_utc_date(test_input.test_date)
        prev_date = _to_utc_date(prev_context.test_date)
        if cur_date is not None and prev_date is not None:
            days = (cur_date - prev_date).days
            if days > 0:
                interval_days = float(days)

    return {
        "inlet_size_in": inlet_in,
        "outlet_size_in": outlet_in,
        "area_expansion_ratio": area_expansion_ratio,
        "orifice_code": orifice_code,
        "make_norm": make_norm,
        "set_pressure": set_p,
        "pop_1": pop_1,
        "pop_2": pop_2,
        "reseat_pressure": reseat_p,
        "hgt_1": hgt_1,
        "hgt_2": hgt_2,
        "first_pop_drift_pct": first_pop_drift_pct,
        "abs_first_pop_drift_pct": abs_first_pop_drift_pct,
        "second_pop_drift_pct": second_pop_drift_pct,
        "pop_repeatability_pct": pop_repeatability_pct,
        "blowdown_pct": blowdown_pct,
        "height_delta_mm": height_delta_mm,
        "lift_change_pct": lift_change_pct,
        "out_of_tol_3pct_flag": out_of_tol_3pct_flag,
        "pop_1_text_fail_flag": p1_fail,
        "pop_2_text_fail_flag": p2_fail,
        "hgt_2_text_fail_flag": h2_fail,
        "visit_number": int(test_input.visit_number),
        "drift_change_vs_prev_pct": drift_change_vs_prev_pct,
        "in_service_height_creep_mm": in_service_height_creep_mm,
        "interval_days": interval_days,
        "is_failed_visit": is_failed_visit,
    }


def context_from_feature_row(
    feature_row: dict[str, Any],
    test_date: datetime | date | None,
) -> PreviousVisitContext:
    """Create a PreviousVisitContext from a computed visit feature row."""
    drift = feature_row.get("abs_first_pop_drift_pct")
    hgt_2 = feature_row.get("hgt_2")
    return PreviousVisitContext(
        abs_first_pop_drift_pct=None if drift is None or math.isnan(drift) else float(drift),
        hgt_2=None if hgt_2 is None or math.isnan(hgt_2) else float(hgt_2),
        test_date=test_date,
    )


def test_record_to_bench_input(
    valve: Valve,
    visit: WorkshopVisit,
    test_rec: ValveTestRecord,
) -> BenchTestInput:
    """Convert ORM Valve + WorkshopVisit + ValveTestRecord into BenchTestInput."""
    set_p = (
        test_rec.required_set_pressure
        if test_rec.required_set_pressure is not None
        else valve.set_pressure
    )
    pop_1 = (
        test_rec.pop_1_pressure
        if test_rec.pop_1_pressure is not None
        else test_rec.measured_set_pressure
    )
    return BenchTestInput(
        set_pressure=_to_float(set_p) if set_p is not None else None,
        pop_1=_to_float(pop_1) if pop_1 is not None else None,
        pop_2=_to_float(test_rec.pop_2_pressure) if test_rec.pop_2_pressure is not None else None,
        reseat_pressure=(
            _to_float(test_rec.reseat_pressure) if test_rec.reseat_pressure is not None else None
        ),
        hgt_1=_to_float(test_rec.height_1_mm) if test_rec.height_1_mm is not None else None,
        hgt_2=_to_float(test_rec.height_2_mm) if test_rec.height_2_mm is not None else None,
        pop_1_text_fail_flag=bool(test_rec.pop_1_text_fail_flag),
        pop_2_text_fail_flag=bool(test_rec.pop_2_text_fail_flag),
        hgt_2_text_fail_flag=bool(test_rec.hgt_2_text_fail_flag),
        remarks=test_rec.remarks or visit.notes,
        test_date=test_rec.test_date,
        visit_number=visit.visit_number,
    )


def get_previous_visit_context(
    session: Session,
    valve: Valve,
    before_visit_number: int | None = None,
) -> tuple[int, PreviousVisitContext | None]:
    """Fetch the most recent prior visit + AS_FOUND bench test for a valve.

    Returns `(next_visit_number, prev_context)`.
    If the valve has no history yet, returns `(1, None)`.
    """
    stmt = select(WorkshopVisit).where(WorkshopVisit.valve_id == valve.valve_id)
    if before_visit_number is not None:
        stmt = stmt.where(WorkshopVisit.visit_number < before_visit_number)
    stmt = stmt.order_by(WorkshopVisit.visit_number.desc()).limit(1)

    prev_visit = session.scalar(stmt)
    if prev_visit is None:
        next_num = before_visit_number if before_visit_number is not None else 1
        return next_num, None

    next_num = (
        before_visit_number
        if before_visit_number is not None
        else (prev_visit.visit_number + 1)
    )

    test_stmt = (
        select(ValveTestRecord)
        .where(ValveTestRecord.visit_id == prev_visit.visit_id)
        .order_by(
            (ValveTestRecord.test_stage == "AS_FOUND").desc(),
            ValveTestRecord.test_date.desc().nulls_last(),
        )
        .limit(1)
    )
    prev_test = session.scalar(test_stmt)
    if prev_test is None:
        return next_num, PreviousVisitContext(test_date=prev_visit.date_received)

    prev_bench = test_record_to_bench_input(valve, prev_visit, prev_test)
    prev_features = compute_feature_row(
        valve_size=valve.valve_size,
        orifice_designation=valve.orifice_designation,
        manufacturer=valve.manufacturer,
        test_input=prev_bench,
        prev_context=None,
    )
    return next_num, context_from_feature_row(prev_features, prev_test.test_date)
