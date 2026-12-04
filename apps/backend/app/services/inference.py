from __future__ import annotations

import hashlib
import json
import math
import threading
import time
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import joblib
import numpy as np
import onnxruntime as ort
import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    AIModel,
    AIPrediction,
    DegradationAssessment,
    DigitalTwinHistory,
    DigitalTwinState,
    FailureRecord,
    MaintenanceRecommendation,
    RULPrediction,
    Valve,
    ValveTestRecord,
    WorkshopVisit,
)
from app.services.features import (
    BENCH_FEATURES,
    CAT_COLS,
    MODEL_D_FEATURES,
    BenchTestInput,
    PreviousVisitContext,
    compute_feature_row,
    context_from_feature_row,
    get_previous_visit_context,
    test_record_to_bench_input,
)
from app.services.physics import (
    PhysicsPlausibilitySummary,
    evaluate_physics_plausibility,
)

REPO_ROOT = Path(__file__).resolve().parents[4]
DEFAULT_JETSON_DIR = REPO_ROOT / "artifacts" / "jetson_pytorch"
DEFAULT_SKLEARN_DIR = REPO_ROOT / "artifacts" / "sklearn"

MODEL_NAMES = {
    "onnx_health": ("valve_health_nano_mlp", "v1"),
    "model_b": ("ivlmf_model_b_condition", "v1"),
    "model_c": ("ivlmf_model_c_health_index", "v1"),
    "model_d": ("ivlmf_model_d_failure_risk", "v1"),
    "anomaly_if": ("ivlmf_anomaly_iforest", "v1"),
}


def _dec(value: float | None, decimals: int) -> Decimal | None:
    if value is None or math.isnan(value) or math.isinf(value):
        return None
    return Decimal(f"{round(float(value), decimals):.{decimals}f}")


def _sanitize_json_dict(raw: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for k, v in raw.items():
        if isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
            out[k] = None
        elif isinstance(v, (np.floating, np.integer)):
            val = v.item()
            out[k] = None if isinstance(val, float) and math.isnan(val) else val
        else:
            out[k] = v
    return out


@dataclass(frozen=True)
class RecommendationSummary:
    recommended_action: str
    risk_priority: str
    due_in_days: int
    technical_justification: str


@dataclass(frozen=True)
class RULSummary:
    predicted_rul_days: int
    predicted_rul_months: float
    lower_bound_days: int
    upper_bound_days: int
    confidence_level: float
    degradation_rate_per_day: float
    degradation_indicator: float
    failure_threshold_hi: float
    validity_status: str
    failure_criterion: str


@dataclass(frozen=True)
class InferenceResult:
    """Unified Edge AI output across ONNX Nano MLP + scikit-learn models + Hybrid RUL."""

    health_index_onnx: float
    health_index_gbdt: float
    fused_health_index: float
    predicted_condition: str
    condition_confidence: float
    condition_probabilities: dict[str, float]
    next_visit_failure_prob: float
    is_anomaly: bool
    anomaly_score: float
    is_cold_start: bool
    visit_number: int
    execution_provider: str
    inference_latency_ms: float
    engineered_features: dict[str, Any]
    recommendation: RecommendationSummary
    rul: RULSummary
    physics: PhysicsPlausibilitySummary

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        data["engineered_features"] = _sanitize_json_dict(self.engineered_features)
        if isinstance(data.get("physics"), dict) and isinstance(
            data["physics"].get("residuals"), dict
        ):
            data["physics"]["residuals"] = _sanitize_json_dict(data["physics"]["residuals"])
        return data


@dataclass(frozen=True)
class PersistedVisitPrediction:
    visit_id: UUID
    visit_number: int
    test_id: UUID
    primary_prediction_id: UUID
    recommendation_id: UUID
    twin_state_version: int
    inference: InferenceResult


def derive_recommendation(
    *,
    fused_health_index: float,
    predicted_condition: str,
    next_visit_failure_prob: float,
    is_anomaly: bool,
    features: dict[str, Any],
    physics: PhysicsPlausibilitySummary | None = None,
) -> RecommendationSummary:
    reasons: list[str] = []
    drift = features.get("abs_first_pop_drift_pct")
    blowdown = features.get("blowdown_pct")
    creep = features.get("in_service_height_creep_mm")

    if drift is not None and not math.isnan(drift) and drift > 3.0:
        reasons.append(f"1st pop set-pressure drift is {drift:.2f}% (>3% ASME/API tolerance)")
    if blowdown is not None and not math.isnan(blowdown) and (blowdown > 12.0 or blowdown < 4.0):
        reasons.append(f"blowdown is {blowdown:.2f}% (outside 4–12% nominal band)")
    if creep is not None and not math.isnan(creep) and abs(creep) > 1.0:
        reasons.append(f"in-service spring/height creep of {creep:+.2f} mm vs prior visit")
    if is_anomaly:
        reasons.append("multivariate bench-test signature flagged as anomalous by Isolation Forest")

    phys_notes = [v.message for v in physics.violations] if physics and physics.violations else []

    if predicted_condition == "FAILED" or fused_health_index < 0.45:
        combined_reasons = reasons + phys_notes
        reason_str = "; ".join(combined_reasons) or "severe bench-test failure / critically low health index"
        return RecommendationSummary(
            recommended_action="REPAIR_OR_OVERHAUL",
            risk_priority="CRITICAL",
            due_in_days=0,
            technical_justification=(
                f"Valve classified as {predicted_condition} (health index {fused_health_index:.3f}, "
                f"next-visit failure risk {next_visit_failure_prob:.1%}): {reason_str}. "
                "Do not release to service without full overhaul and passing AS_LEFT re-test."
            ),
        )

    if physics is not None and physics.status == "IMPLAUSIBLE":
        phys_str = " ".join(phys_notes)
        if physics.primary_attribution == "DATA_OR_GAUGE_ERROR":
            return RecommendationSummary(
                recommended_action="VERIFY_INSTRUMENTATION_AND_RETEST",
                risk_priority="HIGH",
                due_in_days=0,
                technical_justification=(
                    f"Physics plausibility check FAILED (validity INVALID; ML preview {predicted_condition}, "
                    f"health index {fused_health_index:.3f}): {phys_str} "
                    "Likely bench data-entry or pressure/caliper gauge error — verify recorded numbers "
                    "and re-run bench test before releasing to service."
                ),
            )
        return RecommendationSummary(
            recommended_action="INVESTIGATE_DATA_OR_INTERNAL_FAULT",
            risk_priority="HIGH",
            due_in_days=0,
            technical_justification=(
                f"Physics plausibility check FAILED (validity INVALID; ML preview {predicted_condition}, "
                f"health index {fused_health_index:.3f}): {phys_str} "
                "First verify Pop/Height/Reseat entries and caliper datum; if measurements are confirmed "
                "accurate, dismantle valve to inspect for spring yield/buckling or spindle galling."
            ),
        )

    if (
        predicted_condition == "SERVICE_OR_DRIFT"
        or next_visit_failure_prob >= 0.50
        or fused_health_index < 0.75
    ):
        combined_reasons = reasons + phys_notes
        reason_str = "; ".join(combined_reasons) or "elevated drift or next-visit failure risk"
        return RecommendationSummary(
            recommended_action="SERVICE_AND_RECALIBRATE",
            risk_priority="HIGH",
            due_in_days=30,
            technical_justification=(
                f"Condition {predicted_condition} (health index {fused_health_index:.3f}, "
                f"next-visit failure risk {next_visit_failure_prob:.1%}): {reason_str}. "
                "Lap seat/disc, reset spring set pressure, and verify repeatability."
            ),
        )

    if physics is not None and physics.status == "SUSPICIOUS":
        combined_reasons = phys_notes + reasons
        reason_str = " ".join(combined_reasons)
        return RecommendationSummary(
            recommended_action="VERIFY_CALIBRATION_AND_INSPECT",
            risk_priority="MEDIUM",
            due_in_days=30,
            technical_justification=(
                f"Nominal ML condition {predicted_condition} (health index {fused_health_index:.3f}), "
                f"but physics plausibility flagged PROVISIONAL warning: {reason_str} "
                "Confirm bench instrumentation/screw datum or inspect blowdown/seat behavior."
            ),
        )

    if is_anomaly or next_visit_failure_prob >= 0.30:
        reason_str = "; ".join(reasons) or "moderate next-visit failure risk"
        return RecommendationSummary(
            recommended_action="INSPECT_EARLY",
            risk_priority="MEDIUM",
            due_in_days=180,
            technical_justification=(
                f"Valve passed nominal pop limits (health index {fused_health_index:.3f}) "
                f"but warrants shortened inspection interval due to: {reason_str}."
            ),
        )

    return RecommendationSummary(
        recommended_action="ROUTINE_MONITORING",
        risk_priority="LOW",
        due_in_days=365,
        technical_justification=(
            f"Valve within set-pressure, repeatability, blowdown, and Hooke's-law physics tolerances "
            f"(health index {fused_health_index:.3f}, next-visit failure risk {next_visit_failure_prob:.1%}). "
            "Cleared for standard service interval."
        ),
    )


def derive_rul_prediction(
    *,
    fused_health_index: float,
    predicted_condition: str,
    next_visit_failure_prob: float,
    is_anomaly: bool,
    is_cold_start: bool,
    features: dict[str, Any],
    physics: PhysicsPlausibilitySummary | None = None,
) -> RULSummary:
    """Compute Remaining Useful Life (RUL) in days/months with confidence interval bounds."""
    failure_threshold_hi = 0.45
    degradation_indicator = round(max(0.0, 1.0 - fused_health_index), 6)
    failure_criterion = (
        "Health index < 0.45 or 1st pop set-pressure drift > 3% ASME/API tolerance"
    )
    if physics is not None and physics.status == "IMPLAUSIBLE":
        validity_status = "INVALID"
        confidence_level = 50.0
        spread = 0.45
    elif physics is not None and physics.status == "SUSPICIOUS":
        validity_status = "PROVISIONAL"
        confidence_level = 70.0 if is_cold_start else 75.0
        spread = 0.32
    else:
        validity_status = "PROVISIONAL" if is_cold_start else "VALID"
        confidence_level = 85.0 if is_cold_start else 90.0
        spread = 0.28 if is_cold_start else 0.20

    if predicted_condition == "FAILED" or fused_health_index <= failure_threshold_hi:
        return RULSummary(
            predicted_rul_days=0,
            predicted_rul_months=0.0,
            lower_bound_days=0,
            upper_bound_days=0,
            confidence_level=confidence_level,
            degradation_rate_per_day=round(max(0.005, degradation_indicator / 30.0), 6),
            degradation_indicator=degradation_indicator,
            failure_threshold_hi=failure_threshold_hi,
            validity_status=validity_status,
            failure_criterion=failure_criterion,
        )

    health_margin = max(0.0, fused_health_index - failure_threshold_hi)
    # Nominal 24-month (730-day) turnaround cycle from HI=0.99 down to failure threshold HI=0.45
    base_daily_rate = 0.54 / 730.0

    drift = features.get("abs_first_pop_drift_pct")
    drift_val = (
        0.0
        if drift is None or (isinstance(drift, float) and math.isnan(drift))
        else abs(float(drift))
    )
    creep = features.get("in_service_height_creep_mm")
    creep_val = (
        0.0
        if creep is None or (isinstance(creep, float) and math.isnan(creep))
        else abs(float(creep))
    )

    physics_mech_penalty = (
        0.35
        if physics is not None and physics.primary_attribution == "MECHANICAL_FAULT"
        else 0.0
    )
    hazard_multiplier = (
        1.0
        + 2.0 * next_visit_failure_prob
        + (0.50 if is_anomaly else 0.0)
        + physics_mech_penalty
        + 0.35 * min(2.5, drift_val / 3.0)
        + 0.25 * min(2.0, creep_val / 1.0)
    )
    daily_rate = round(base_daily_rate * hazard_multiplier, 6)
    raw_days = health_margin / max(daily_rate, 1e-6)
    rul_days = int(np.clip(round(raw_days), 15, 730))

    lower_days = max(1, int(round(rul_days * (1.0 - spread))))
    upper_days = min(1095, int(round(rul_days * (1.0 + spread))))
    rul_months = round(rul_days / 30.44, 1)

    return RULSummary(
        predicted_rul_days=rul_days,
        predicted_rul_months=rul_months,
        lower_bound_days=lower_days,
        upper_bound_days=upper_days,
        confidence_level=confidence_level,
        degradation_rate_per_day=daily_rate,
        degradation_indicator=degradation_indicator,
        failure_threshold_hi=failure_threshold_hi,
        validity_status=validity_status,
        failure_criterion=failure_criterion,
    )


class EdgeInferenceEngine:
    """Offline-first inference engine combining ONNX Runtime + scikit-learn models.

    Automatically prefers TensorRT -> CUDA -> CPU execution providers so the
    exact same service runs on a developer PC (CPU) and on Jetson Orin Nano (GPU/TensorRT).
    """

    def __init__(
        self,
        jetson_dir: Path = DEFAULT_JETSON_DIR,
        sklearn_dir: Path = DEFAULT_SKLEARN_DIR,
    ) -> None:
        self.jetson_dir = Path(jetson_dir)
        self.sklearn_dir = Path(sklearn_dir)

        preprocess_path = self.jetson_dir / "preprocess.json"
        onnx_path = self.jetson_dir / "health_index_nano.onnx"
        if not preprocess_path.exists():
            raise FileNotFoundError(f"Missing ONNX preprocessing metadata: {preprocess_path}")
        if not onnx_path.exists():
            raise FileNotFoundError(f"Missing ONNX model artifact: {onnx_path}")

        self.preprocess: dict[str, Any] = json.loads(preprocess_path.read_text(encoding="utf-8"))
        self._scaler_mean = np.asarray(self.preprocess["scaler_mean"], dtype=np.float32)
        self._scaler_scale = np.asarray(self.preprocess["scaler_scale"], dtype=np.float32)

        available = ort.get_available_providers()
        preferred_order = [
            "TensorrtExecutionProvider",
            "CUDAExecutionProvider",
            "CPUExecutionProvider",
        ]
        selected_providers = [p for p in preferred_order if p in available] or available
        self.ort_session = ort.InferenceSession(str(onnx_path), providers=selected_providers)
        active_providers = self.ort_session.get_providers()
        self.active_provider = active_providers[0] if active_providers else "CPUExecutionProvider"

        self.model_b_bundle: dict[str, Any] = joblib.load(self.sklearn_dir / "model_b.joblib")
        self.model_c_bundle: dict[str, Any] = joblib.load(self.sklearn_dir / "model_c.joblib")
        self.model_d_bundle: dict[str, Any] = joblib.load(self.sklearn_dir / "model_d.joblib")
        self.anomaly_bundle: dict[str, Any] = joblib.load(self.sklearn_dir / "anomaly_if.joblib")

    def status_summary(self) -> dict[str, Any]:
        return {
            "onnx_model_loaded": True,
            "active_execution_provider": self.active_provider,
            "available_execution_providers": ort.get_available_providers(),
            "sklearn_models_loaded": ["model_b", "model_c", "model_d", "anomaly_if"],
            "onnx_input_dim": int(self.preprocess["input_dim"]),
            "physics_engine_enabled": True,
            "physics_engine_version": "prv_first_principles_v1",
        }

    def _prepare_onnx_tensor(self, feature_row: dict[str, Any]) -> np.ndarray:
        numeric_cols: list[str] = self.preprocess["numeric_cols"]
        medians: dict[str, float] = self.preprocess["medians"]
        cat_cols: list[str] = self.preprocess["cat_cols"]
        cat_vocab: dict[str, list[str]] = self.preprocess["cat_vocab"]

        num_vals = np.empty(len(numeric_cols), dtype=np.float32)
        for idx, col in enumerate(numeric_cols):
            raw_val = feature_row.get(col)
            if raw_val is None or (isinstance(raw_val, float) and math.isnan(raw_val)):
                num_vals[idx] = float(medians[col])
            else:
                num_vals[idx] = float(raw_val)

        scaled_num = (num_vals - self._scaler_mean) / self._scaler_scale

        parts: list[np.ndarray] = [scaled_num]
        for col in cat_cols:
            vocab = cat_vocab[col]
            raw_cat = str(feature_row.get(col) or "UNKNOWN")
            one_hot = np.zeros(len(vocab), dtype=np.float32)
            if raw_cat in vocab:
                one_hot[vocab.index(raw_cat)] = 1.0
            parts.append(one_hot)

        combined = np.concatenate(parts, axis=0).reshape(1, -1)
        return combined.astype(np.float32)

    def _prepare_sklearn_frame(
        self,
        feature_row: dict[str, Any],
        columns: list[str],
        categories: dict[str, list[str]],
    ) -> pd.DataFrame:
        data: dict[str, Any] = {}
        for col in columns:
            if col in CAT_COLS:
                val = str(feature_row.get(col) or "UNKNOWN")
                data[col] = pd.Categorical([val], categories=categories[col])
            else:
                raw = feature_row.get(col)
                data[col] = [float("nan") if raw is None else float(raw)]
        return pd.DataFrame(data, columns=columns)

    def predict_from_features(self, feature_row: dict[str, Any]) -> InferenceResult:
        t0 = time.perf_counter()

        # 1. ONNX Nano MLP health index
        onnx_input = self._prepare_onnx_tensor(feature_row)
        onnx_out = self.ort_session.run(["health_index"], {"features": onnx_input})[0]
        health_onnx = float(np.clip(float(np.asarray(onnx_out).reshape(-1)[0]), 0.02, 0.99))

        # 2. Model B (Condition Classifier) & Model C (GBDT Health Index)
        cats_b = self.model_b_bundle["categories"]
        df_bench = self._prepare_sklearn_frame(feature_row, BENCH_FEATURES, cats_b)

        model_b = self.model_b_bundle["model"]
        probs_b = model_b.predict_proba(df_bench)[0]
        classes_b = [str(c) for c in model_b.classes_]
        prob_map = {cls: round(float(p), 6) for cls, p in zip(classes_b, probs_b)}
        best_idx = int(np.argmax(probs_b))
        pred_condition = classes_b[best_idx]
        cond_confidence = float(np.clip(float(probs_b[best_idx]), 0.0, 1.0))

        model_c = self.model_c_bundle["model"]
        health_gbdt = float(np.clip(float(model_c.predict(df_bench)[0]), 0.02, 0.99))

        fused_health = round(0.5 * health_onnx + 0.5 * health_gbdt, 4)

        # 3. Model D (Next-Visit Failure Risk)
        cats_d = self.model_d_bundle["categories"]
        df_d = self._prepare_sklearn_frame(feature_row, MODEL_D_FEATURES, cats_d)
        model_d = self.model_d_bundle["model"]
        next_fail_prob = float(np.clip(float(model_d.predict_proba(df_d)[0, 1]), 0.0, 1.0))

        # 4. Isolation Forest Anomaly Detector
        anom_features: list[str] = self.anomaly_bundle["features"]
        anom_medians: dict[str, float] = self.anomaly_bundle["medians"]
        anom_row = {
            col: [
                float(anom_medians[col])
                if feature_row.get(col) is None
                or (isinstance(feature_row.get(col), float) and math.isnan(feature_row[col]))
                else float(feature_row[col])
            ]
            for col in anom_features
        }
        df_anom = pd.DataFrame(anom_row, columns=anom_features)
        anom_model = self.anomaly_bundle["model"]
        is_anomaly = bool(int(anom_model.predict(df_anom)[0]) == -1)
        anomaly_score = float(anom_model.decision_function(df_anom)[0])

        # 5. First-Principles PRV Physics Plausibility & Residual Engine
        physics = evaluate_physics_plausibility(feature_row)

        latency_ms = round((time.perf_counter() - t0) * 1000.0, 3)

        is_cold_start = bool(
            int(feature_row.get("visit_number", 1)) == 1
            and math.isnan(float(feature_row.get("drift_change_vs_prev_pct", float("nan"))))
        )

        rec = derive_recommendation(
            fused_health_index=fused_health,
            predicted_condition=pred_condition,
            next_visit_failure_prob=next_fail_prob,
            is_anomaly=is_anomaly,
            features=feature_row,
            physics=physics,
        )
        rul = derive_rul_prediction(
            fused_health_index=fused_health,
            predicted_condition=pred_condition,
            next_visit_failure_prob=next_fail_prob,
            is_anomaly=is_anomaly,
            is_cold_start=is_cold_start,
            features=feature_row,
            physics=physics,
        )

        return InferenceResult(
            health_index_onnx=round(health_onnx, 4),
            health_index_gbdt=round(health_gbdt, 4),
            fused_health_index=fused_health,
            predicted_condition=pred_condition,
            condition_confidence=round(cond_confidence, 6),
            condition_probabilities=prob_map,
            next_visit_failure_prob=round(next_fail_prob, 6),
            is_anomaly=is_anomaly,
            anomaly_score=round(anomaly_score, 6),
            is_cold_start=is_cold_start,
            visit_number=int(feature_row.get("visit_number", 1)),
            execution_provider=self.active_provider,
            inference_latency_ms=latency_ms,
            engineered_features=feature_row,
            recommendation=rec,
            rul=rul,
            physics=physics,
        )

    def predict_for_valve_input(
        self,
        valve: Valve,
        test_input: BenchTestInput,
        prev_context: PreviousVisitContext | None = None,
    ) -> InferenceResult:
        features = compute_feature_row(
            valve_size=valve.valve_size,
            orifice_designation=valve.orifice_designation,
            manufacturer=valve.manufacturer,
            test_input=test_input,
            prev_context=prev_context,
        )
        return self.predict_from_features(features)


_ENGINE_LOCK = threading.Lock()
_DEFAULT_ENGINE: EdgeInferenceEngine | None = None


def get_inference_engine() -> EdgeInferenceEngine:
    global _DEFAULT_ENGINE
    if _DEFAULT_ENGINE is None:
        with _ENGINE_LOCK:
            if _DEFAULT_ENGINE is None:
                _DEFAULT_ENGINE = EdgeInferenceEngine()
    return _DEFAULT_ENGINE


def reload_inference_engine(
    jetson_dir: Path = DEFAULT_JETSON_DIR,
    sklearn_dir: Path = DEFAULT_SKLEARN_DIR,
) -> EdgeInferenceEngine:
    """Thread-safely reload the live ONNX + scikit-learn inference singleton after retraining."""
    global _DEFAULT_ENGINE
    with _ENGINE_LOCK:
        _DEFAULT_ENGINE = EdgeInferenceEngine(jetson_dir=jetson_dir, sklearn_dir=sklearn_dir)
        return _DEFAULT_ENGINE


def _ensure_registered_models(session: Session) -> dict[str, AIModel]:
    """Fetch the latest DEPLOYED AIModel rows (or register v1 on-the-fly if DB wasn't seeded yet)."""
    result: dict[str, AIModel] = {}
    now_utc = datetime.now(timezone.utc)
    default_specs = {
        "onnx_health": ("regression", "health index", "onnxruntime", DEFAULT_JETSON_DIR / "health_index_nano.onnx"),
        "model_b": ("classification", "condition assessment", "scikit-learn", DEFAULT_SKLEARN_DIR / "model_b.joblib"),
        "model_c": ("regression", "health index", "scikit-learn", DEFAULT_SKLEARN_DIR / "model_c.joblib"),
        "model_d": ("classification", "RUL", "scikit-learn", DEFAULT_SKLEARN_DIR / "model_d.joblib"),
        "anomaly_if": ("hybrid", "condition assessment", "scikit-learn", DEFAULT_SKLEARN_DIR / "anomaly_if.joblib"),
    }

    for key, (m_name, m_ver) in MODEL_NAMES.items():
        row = session.scalar(
            select(AIModel)
            .where(
                AIModel.model_name == m_name,
                AIModel.model_status == "DEPLOYED",
            )
            .order_by(AIModel.training_date.desc())
            .limit(1)
        )
        if row is None:
            row = session.scalar(
                select(AIModel).where(
                    AIModel.model_name == m_name,
                    AIModel.model_version == m_ver,
                )
            )
        if row is None:
            m_type, purpose, fw, path = default_specs[key]
            checksum = hashlib.sha256(path.read_bytes()).hexdigest() if path.exists() else None
            row = AIModel(
                model_id=uuid4(),
                model_name=m_name,
                model_version=m_ver,
                model_type=m_type,
                model_purpose=purpose,
                framework=fw,
                training_date=now_utc,
                model_file_path=str(path.relative_to(REPO_ROOT)).replace("\\", "/"),
                model_checksum=checksum,
                deployment_target="jetson_orin_nano",
                model_status="DEPLOYED",
            )
            session.add(row)
            session.flush()
        result[key] = row
    return result


def _persist_inference_for_visit_test(
    session: Session,
    *,
    valve: Valve,
    visit: WorkshopVisit,
    test_rec: ValveTestRecord,
    inference: InferenceResult,
    models_map: dict[str, AIModel],
    data_origin: str,
    update_twin: bool = True,
) -> tuple[AIPrediction, MaintenanceRecommendation, int]:
    now_utc = datetime.now(timezone.utc)
    physics_dict = inference.to_dict()["physics"]
    input_ref = {
        "visit_id": str(visit.visit_id),
        "visit_number": visit.visit_number,
        "test_id": str(test_rec.test_id),
        "is_cold_start": inference.is_cold_start,
        "execution_provider": inference.execution_provider,
        "features": _sanitize_json_dict(inference.engineered_features),
        "physics": physics_dict,
    }

    # 1. Primary ONNX Edge Health Index prediction
    pred_onnx = AIPrediction(
        prediction_id=uuid4(),
        valve_id=valve.valve_id,
        model_id=models_map["onnx_health"].model_id,
        prediction_timestamp=now_utc,
        prediction_type="health_index",
        predicted_value=_dec(inference.health_index_onnx, 6),
        predicted_unit="index_0_to_1",
        inference_latency_ms=_dec(inference.inference_latency_ms, 3),
        input_data_reference={
            **input_ref,
            "fused_health_index": inference.fused_health_index,
            "health_index_gbdt": inference.health_index_gbdt,
        },
        prediction_status="COMPLETED",
        expert_review_status="UNREVIEWED",
        data_origin=data_origin,
    )

    # 2. Condition classification (Model B)
    pred_b = AIPrediction(
        prediction_id=uuid4(),
        valve_id=valve.valve_id,
        model_id=models_map["model_b"].model_id,
        prediction_timestamp=now_utc,
        prediction_type="condition_assessment",
        predicted_class=inference.predicted_condition,
        confidence_score=_dec(inference.condition_confidence, 6),
        inference_latency_ms=_dec(inference.inference_latency_ms, 3),
        input_data_reference={
            **input_ref,
            "probabilities": inference.condition_probabilities,
        },
        prediction_status="COMPLETED",
        expert_review_status="UNREVIEWED",
        data_origin=data_origin,
    )

    # 3. GBDT Health Index (Model C)
    pred_c = AIPrediction(
        prediction_id=uuid4(),
        valve_id=valve.valve_id,
        model_id=models_map["model_c"].model_id,
        prediction_timestamp=now_utc,
        prediction_type="health_index",
        predicted_value=_dec(inference.health_index_gbdt, 6),
        predicted_unit="index_0_to_1",
        inference_latency_ms=_dec(inference.inference_latency_ms, 3),
        input_data_reference=input_ref,
        prediction_status="COMPLETED",
        expert_review_status="UNREVIEWED",
        data_origin=data_origin,
    )

    # 4. Next-Visit Failure Risk (Model D)
    pred_d = AIPrediction(
        prediction_id=uuid4(),
        valve_id=valve.valve_id,
        model_id=models_map["model_d"].model_id,
        prediction_timestamp=now_utc,
        prediction_type="next_visit_failure_risk",
        predicted_class="HIGH_RISK" if inference.next_visit_failure_prob >= 0.5 else "LOW_RISK",
        confidence_score=_dec(inference.next_visit_failure_prob, 6),
        predicted_value=_dec(inference.next_visit_failure_prob, 6),
        predicted_unit="probability",
        inference_latency_ms=_dec(inference.inference_latency_ms, 3),
        input_data_reference=input_ref,
        prediction_status="COMPLETED",
        expert_review_status="UNREVIEWED",
        data_origin=data_origin,
    )

    # 5. Isolation Forest Anomaly Detection
    pred_anom = AIPrediction(
        prediction_id=uuid4(),
        valve_id=valve.valve_id,
        model_id=models_map["anomaly_if"].model_id,
        prediction_timestamp=now_utc,
        prediction_type="anomaly_detection",
        predicted_class="ANOMALY" if inference.is_anomaly else "NORMAL",
        predicted_value=_dec(inference.anomaly_score, 6),
        predicted_unit="decision_score",
        inference_latency_ms=_dec(inference.inference_latency_ms, 3),
        input_data_reference=input_ref,
        prediction_status="COMPLETED",
        expert_review_status="UNREVIEWED",
        data_origin=data_origin,
    )

    session.add_all([pred_onnx, pred_b, pred_c, pred_d, pred_anom])
    session.flush()

    # 6. Degradation Assessment & Remaining Useful Life (RUL) Prediction
    active_model_ver = models_map["onnx_health"].model_version or "v1"
    degradation_row = DegradationAssessment(
        assessment_id=uuid4(),
        valve_id=valve.valve_id,
        visit_id=visit.visit_id,
        assessment_timestamp=now_utc,
        physics_model_version=f"hybrid_rul_{active_model_ver}",
        input_measurement_ids={
            "visit_id": str(visit.visit_id),
            "visit_number": visit.visit_number,
            "test_id": str(test_rec.test_id),
        },
        degradation_indicator=_dec(inference.rul.degradation_indicator, 6),
        predicted_degradation_rate=_dec(inference.rul.degradation_rate_per_day, 8),
        uncertainty_estimate={
            "lower_bound_days": inference.rul.lower_bound_days,
            "upper_bound_days": inference.rul.upper_bound_days,
            "confidence_level": inference.rul.confidence_level,
        },
        applicability_status=inference.rul.validity_status,
        calculation_result={
            "predicted_rul_days": inference.rul.predicted_rul_days,
            "predicted_rul_months": inference.rul.predicted_rul_months,
            "failure_threshold_hi": inference.rul.failure_threshold_hi,
            "physics_status": inference.physics.status,
            "physics_attribution": inference.physics.primary_attribution,
        },
        data_origin=data_origin,
        created_at=now_utc,
    )
    session.add(degradation_row)
    session.flush()

    rul_row = RULPrediction(
        rul_prediction_id=uuid4(),
        valve_id=valve.valve_id,
        ai_prediction_id=pred_onnx.prediction_id,
        degradation_assessment_id=degradation_row.assessment_id,
        prediction_timestamp=now_utc,
        predicted_rul_value=_dec(float(inference.rul.predicted_rul_days), 4),
        rul_unit="DAYS",
        prediction_horizon=_dec(730.0, 4),
        failure_criterion=inference.rul.failure_criterion,
        lower_uncertainty_bound=_dec(float(inference.rul.lower_bound_days), 4),
        upper_uncertainty_bound=_dec(float(inference.rul.upper_bound_days), 4),
        confidence_level=_dec(inference.rul.confidence_level, 2),
        model_version=active_model_ver,
        prediction_validity_status=inference.rul.validity_status,
        data_origin=data_origin,
    )
    session.add(rul_row)
    session.flush()

    base_date: date = (
        test_rec.test_date.astimezone(timezone.utc).date()
        if test_rec.test_date is not None
        else now_utc.date()
    )
    due_date = base_date + timedelta(days=inference.recommendation.due_in_days)

    rec_row = MaintenanceRecommendation(
        recommendation_id=uuid4(),
        valve_id=valve.valve_id,
        visit_id=visit.visit_id,
        prediction_id=pred_onnx.prediction_id,
        degradation_assessment_id=degradation_row.assessment_id,
        recommendation_timestamp=now_utc,
        recommended_action=inference.recommendation.recommended_action,
        technical_justification=inference.recommendation.technical_justification,
        risk_priority=inference.recommendation.risk_priority,
        recommended_due_date=due_date,
        decision_status="PENDING",
    )
    session.add(rec_row)

    twin_version = 0
    if update_twin:
        op_status = (
            "OUT_OF_SERVICE"
            if inference.predicted_condition == "FAILED"
            else (
                "IN_MAINTENANCE"
                if (
                    inference.predicted_condition == "SERVICE_OR_DRIFT"
                    or inference.physics.status == "IMPLAUSIBLE"
                )
                else "IN_SERVICE"
            )
        )
        valve.operational_status = op_status
        valve.updated_at = now_utc

        twin = session.scalar(
            select(DigitalTwinState).where(DigitalTwinState.valve_id == valve.valve_id)
        )
        degradation_val = round(1.0 - inference.fused_health_index, 6)

        if twin is None:
            twin_version = 1
            twin = DigitalTwinState(
                twin_state_id=uuid4(),
                valve_id=valve.valve_id,
                state_timestamp=now_utc,
                operational_status=op_status,
                health_score=_dec(inference.fused_health_index, 3),
                degradation_indicator=_dec(degradation_val, 6),
                last_visit_id=visit.visit_id,
                last_test_id=test_rec.test_id,
                latest_ai_prediction_id=pred_onnx.prediction_id,
                latest_degradation_assessment_id=degradation_row.assessment_id,
                state_version=twin_version,
                state_source="FUSED",
                updated_at=now_utc,
            )
            session.add(twin)
        else:
            # Close previous history window if one exists
            prev_hist = session.scalar(
                select(DigitalTwinHistory).where(
                    DigitalTwinHistory.valve_id == valve.valve_id,
                    DigitalTwinHistory.state_version == twin.state_version,
                )
            )
            if prev_hist is not None and prev_hist.valid_to is None:
                prev_hist.valid_to = now_utc

            twin_version = twin.state_version + 1
            twin.state_timestamp = now_utc
            twin.operational_status = op_status
            twin.health_score = _dec(inference.fused_health_index, 3)
            twin.degradation_indicator = _dec(degradation_val, 6)
            twin.last_visit_id = visit.visit_id
            twin.last_test_id = test_rec.test_id
            twin.latest_ai_prediction_id = pred_onnx.prediction_id
            twin.latest_degradation_assessment_id = degradation_row.assessment_id
            twin.state_version = twin_version
            twin.state_source = "FUSED"
            twin.updated_at = now_utc

        session.add(
            DigitalTwinHistory(
                history_id=uuid4(),
                valve_id=valve.valve_id,
                state_version=twin_version,
                valid_from=now_utc,
                state_snapshot={
                    "fused_health_index": inference.fused_health_index,
                    "health_index_onnx": inference.health_index_onnx,
                    "health_index_gbdt": inference.health_index_gbdt,
                    "predicted_condition": inference.predicted_condition,
                    "next_visit_failure_prob": inference.next_visit_failure_prob,
                    "predicted_rul_days": inference.rul.predicted_rul_days,
                    "is_anomaly": inference.is_anomaly,
                    "physics_status": inference.physics.status,
                    "visit_number": visit.visit_number,
                    "recommended_action": inference.recommendation.recommended_action,
                },
                trigger_event="PREDICTION",
                source_record_id=pred_onnx.prediction_id,
            )
        )

    return pred_onnx, rec_row, twin_version


def _create_visit_and_test_rows(
    session: Session,
    *,
    valve: Valve,
    bench_input: BenchTestInput,
    visit_number: int,
    predicted_condition: str,
    physics_status: str = "PLAUSIBLE",
    data_origin: str,
    work_order_number: str | None = None,
    removal_reason: str | None = None,
    notes: str | None = None,
) -> tuple[WorkshopVisit, ValveTestRecord]:
    now_utc = datetime.now(timezone.utc)
    if isinstance(bench_input.test_date, datetime):
        test_dt = (
            bench_input.test_date
            if bench_input.test_date.tzinfo is not None
            else bench_input.test_date.replace(tzinfo=timezone.utc)
        )
    elif isinstance(bench_input.test_date, date):
        test_dt = datetime(
            bench_input.test_date.year,
            bench_input.test_date.month,
            bench_input.test_date.day,
            tzinfo=timezone.utc,
        )
    else:
        test_dt = now_utc

    disposition = (
        "REJECTED"
        if predicted_condition == "FAILED"
        else (
            "IN_PROGRESS"
            if (predicted_condition == "SERVICE_OR_DRIFT" or physics_status == "IMPLAUSIBLE")
            else "RELEASED_TO_SERVICE"
        )
    )

    visit = WorkshopVisit(
        visit_id=uuid4(),
        valve_id=valve.valve_id,
        visit_number=visit_number,
        work_order_number=work_order_number,
        removal_reason=removal_reason,
        date_received=test_dt,
        date_completed=test_dt if disposition != "IN_PROGRESS" else None,
        date_returned_to_service=test_dt if disposition == "RELEASED_TO_SERVICE" else None,
        disposition=disposition,
        notes=notes or bench_input.remarks,
        created_at=now_utc,
    )
    session.add(visit)
    session.flush()

    if predicted_condition == "FAILED":
        test_result = "FAIL"
    elif predicted_condition == "SERVICE_OR_DRIFT" or physics_status == "IMPLAUSIBLE":
        test_result = "INDETERMINATE"
    else:
        test_result = "PASS"

    set_p_dec = _dec(bench_input.set_pressure, 4) or valve.set_pressure
    pop_1_dec = _dec(bench_input.pop_1, 4)

    test_rec = ValveTestRecord(
        test_id=uuid4(),
        visit_id=visit.visit_id,
        test_stage="AS_FOUND",
        test_type="SET_PRESSURE",
        test_date=test_dt,
        required_set_pressure=set_p_dec,
        measured_set_pressure=pop_1_dec,
        pop_1_pressure=pop_1_dec,
        pop_2_pressure=_dec(bench_input.pop_2, 4),
        reseat_pressure=_dec(bench_input.reseat_pressure, 4),
        height_1_mm=_dec(bench_input.hgt_1, 4),
        height_2_mm=_dec(bench_input.hgt_2, 4),
        pop_1_text_fail_flag=bool(bench_input.pop_1_text_fail_flag),
        pop_2_text_fail_flag=bool(bench_input.pop_2_text_fail_flag),
        hgt_2_text_fail_flag=bool(bench_input.hgt_2_text_fail_flag),
        remarks=bench_input.remarks,
        test_result=test_result,
        data_origin=data_origin,
    )
    session.add(test_rec)
    session.flush()

    if predicted_condition == "FAILED":
        session.add(
            FailureRecord(
                failure_id=uuid4(),
                valve_id=valve.valve_id,
                visit_id=visit.visit_id,
                test_id=test_rec.test_id,
                failure_mode="BENCH_TEST_FAILURE",
                failure_criterion=bench_input.remarks or "AI/bench test classified as FAILED",
                detected_at=test_dt,
                censoring="EVENT_OBSERVED",
                notes=bench_input.remarks,
                data_origin=data_origin,
            )
        )

    session.flush()
    return visit, test_rec


def record_new_test_and_infer(
    session: Session,
    *,
    valve: Valve,
    test_input: BenchTestInput,
    engine: EdgeInferenceEngine | None = None,
    data_origin: str = "MANUAL",
    work_order_number: str | None = None,
    removal_reason: str | None = None,
    notes: str | None = None,
) -> PersistedVisitPrediction:
    """Handle Case 1 follow-up OR Case 3 cold-start test entry + Edge AI inference.

    - If the valve already has visit history, computes true drift/creep/interval deltas.
    - If the valve has zero history, sets visit_number=1 and imputes lag features cleanly.
    """
    inf_engine = engine or get_inference_engine()
    models_map = _ensure_registered_models(session)

    next_visit_num, prev_ctx = get_previous_visit_context(session, valve)
    effective_set_p = (
        test_input.set_pressure
        if test_input.set_pressure is not None
        else (float(valve.set_pressure) if valve.set_pressure is not None else None)
    )
    resolved_input = BenchTestInput(
        set_pressure=effective_set_p,
        pop_1=test_input.pop_1,
        pop_2=test_input.pop_2,
        reseat_pressure=test_input.reseat_pressure,
        hgt_1=test_input.hgt_1,
        hgt_2=test_input.hgt_2,
        pop_1_text_fail_flag=test_input.pop_1_text_fail_flag,
        pop_2_text_fail_flag=test_input.pop_2_text_fail_flag,
        hgt_2_text_fail_flag=test_input.hgt_2_text_fail_flag,
        remarks=test_input.remarks,
        test_date=test_input.test_date or datetime.now(timezone.utc),
        visit_number=next_visit_num,
    )

    inference = inf_engine.predict_for_valve_input(valve, resolved_input, prev_ctx)
    visit, test_rec = _create_visit_and_test_rows(
        session,
        valve=valve,
        bench_input=resolved_input,
        visit_number=next_visit_num,
        predicted_condition=inference.predicted_condition,
        physics_status=inference.physics.status,
        data_origin=data_origin,
        work_order_number=work_order_number,
        removal_reason=removal_reason,
        notes=notes,
    )

    pred_onnx, rec_row, twin_ver = _persist_inference_for_visit_test(
        session,
        valve=valve,
        visit=visit,
        test_rec=test_rec,
        inference=inference,
        models_map=models_map,
        data_origin=data_origin,
        update_twin=True,
    )
    session.flush()

    return PersistedVisitPrediction(
        visit_id=visit.visit_id,
        visit_number=visit.visit_number,
        test_id=test_rec.test_id,
        primary_prediction_id=pred_onnx.prediction_id,
        recommendation_id=rec_row.recommendation_id,
        twin_state_version=twin_ver,
        inference=inference,
    )


def backfill_historical_tests_and_infer(
    session: Session,
    *,
    valve: Valve,
    historical_inputs: list[BenchTestInput],
    engine: EdgeInferenceEngine | None = None,
    data_origin: str = "MANUAL",
) -> list[PersistedVisitPrediction]:
    """Handle Case 2: Operator backfills 1+ historical test records on a passport.

    Sorts records chronologically, chains visit-to-visit drift/height-creep context
    across the sequence, persists all visits/tests/predictions, and updates DigitalTwinState
    from the final visit.
    """
    if not historical_inputs:
        return []

    inf_engine = engine or get_inference_engine()
    models_map = _ensure_registered_models(session)

    start_visit_num, prev_ctx = get_previous_visit_context(session, valve)

    def _sort_key(idx_and_item: tuple[int, BenchTestInput]) -> tuple[int, date, int]:
        idx, item = idx_and_item
        if item.test_date is None:
            return (0, date(1970, 1, 1), idx)
        d = (
            item.test_date.date()
            if isinstance(item.test_date, datetime)
            else item.test_date
        )
        return (1, d, idx)

    ordered = [item for _, item in sorted(enumerate(historical_inputs), key=_sort_key)]
    results: list[PersistedVisitPrediction] = []

    for offset, raw_item in enumerate(ordered):
        visit_num = start_visit_num + offset
        is_last = offset == (len(ordered) - 1)
        effective_set_p = (
            raw_item.set_pressure
            if raw_item.set_pressure is not None
            else (float(valve.set_pressure) if valve.set_pressure is not None else None)
        )
        resolved = BenchTestInput(
            set_pressure=effective_set_p,
            pop_1=raw_item.pop_1,
            pop_2=raw_item.pop_2,
            reseat_pressure=raw_item.reseat_pressure,
            hgt_1=raw_item.hgt_1,
            hgt_2=raw_item.hgt_2,
            pop_1_text_fail_flag=raw_item.pop_1_text_fail_flag,
            pop_2_text_fail_flag=raw_item.pop_2_text_fail_flag,
            hgt_2_text_fail_flag=raw_item.hgt_2_text_fail_flag,
            remarks=raw_item.remarks,
            test_date=raw_item.test_date,
            visit_number=visit_num,
        )

        inference = inf_engine.predict_for_valve_input(valve, resolved, prev_ctx)
        visit, test_rec = _create_visit_and_test_rows(
            session,
            valve=valve,
            bench_input=resolved,
            visit_number=visit_num,
            predicted_condition=inference.predicted_condition,
            physics_status=inference.physics.status,
            data_origin=data_origin,
        )
        pred_onnx, rec_row, twin_ver = _persist_inference_for_visit_test(
            session,
            valve=valve,
            visit=visit,
            test_rec=test_rec,
            inference=inference,
            models_map=models_map,
            data_origin=data_origin,
            update_twin=is_last,
        )
        prev_ctx = context_from_feature_row(inference.engineered_features, resolved.test_date)
        results.append(
            PersistedVisitPrediction(
                visit_id=visit.visit_id,
                visit_number=visit.visit_number,
                test_id=test_rec.test_id,
                primary_prediction_id=pred_onnx.prediction_id,
                recommendation_id=rec_row.recommendation_id,
                twin_state_version=twin_ver,
                inference=inference,
            )
        )

    session.flush()
    return results


def ensure_predictions_for_existing_history(
    session: Session,
    *,
    valve: Valve,
    engine: EdgeInferenceEngine | None = None,
) -> list[AIPrediction]:
    """Ensure a passport with historical visits (e.g. seeded from CSV) has AI predictions.

    If AIPrediction rows already exist for this valve, returns them directly without
    re-running inference. Otherwise walks its existing WorkshopVisits chronologically,
    computes predictions + recommendations, and updates DigitalTwinState.
    """
    existing_preds = list(
        session.scalars(
            select(AIPrediction)
            .where(AIPrediction.valve_id == valve.valve_id)
            .order_by(AIPrediction.prediction_timestamp.desc())
        ).all()
    )
    existing_ruls = list(
        session.scalars(
            select(RULPrediction).where(RULPrediction.valve_id == valve.valve_id)
        ).all()
    )
    if existing_preds and existing_ruls:
        return existing_preds

    visits = list(
        session.scalars(
            select(WorkshopVisit)
            .where(WorkshopVisit.valve_id == valve.valve_id)
            .order_by(WorkshopVisit.visit_number.asc())
        ).all()
    )
    if not visits:
        return []

    inf_engine = engine or get_inference_engine()
    models_map = _ensure_registered_models(session)
    prev_ctx: PreviousVisitContext | None = None

    if existing_preds and not existing_ruls:
        # Backfill RULPrediction & DegradationAssessment for passports evaluated prior to RUL support
        now_utc = datetime.now(timezone.utc)
        active_model_ver = models_map["onnx_health"].model_version or "v1"
        for visit in visits:
            test_rec = session.scalar(
                select(ValveTestRecord)
                .where(ValveTestRecord.visit_id == visit.visit_id)
                .order_by((ValveTestRecord.test_stage == "AS_FOUND").desc())
                .limit(1)
            )
            if test_rec is None:
                continue
            bench_input = test_record_to_bench_input(valve, visit, test_rec)
            inference = inf_engine.predict_for_valve_input(valve, bench_input, prev_ctx)
            prev_ctx = context_from_feature_row(
                inference.engineered_features, test_rec.test_date
            )

            matching_onnx = next(
                (
                    p
                    for p in existing_preds
                    if p.prediction_type == "health_index"
                    and isinstance(p.input_data_reference, dict)
                    and str(p.input_data_reference.get("visit_id")) == str(visit.visit_id)
                    and "fused_health_index" in p.input_data_reference
                ),
                existing_preds[0],
            )
            deg_row = DegradationAssessment(
                assessment_id=uuid4(),
                valve_id=valve.valve_id,
                visit_id=visit.visit_id,
                assessment_timestamp=now_utc,
                physics_model_version=f"hybrid_rul_{active_model_ver}",
                input_measurement_ids={
                    "visit_id": str(visit.visit_id),
                    "visit_number": visit.visit_number,
                    "test_id": str(test_rec.test_id),
                },
                degradation_indicator=_dec(inference.rul.degradation_indicator, 6),
                predicted_degradation_rate=_dec(inference.rul.degradation_rate_per_day, 8),
                uncertainty_estimate={
                    "lower_bound_days": inference.rul.lower_bound_days,
                    "upper_bound_days": inference.rul.upper_bound_days,
                    "confidence_level": inference.rul.confidence_level,
                },
                applicability_status=inference.rul.validity_status,
                calculation_result={
                    "predicted_rul_days": inference.rul.predicted_rul_days,
                    "predicted_rul_months": inference.rul.predicted_rul_months,
                    "failure_threshold_hi": inference.rul.failure_threshold_hi,
                },
                data_origin=test_rec.data_origin or "REAL",
                created_at=now_utc,
            )
            session.add(deg_row)
            session.flush()
            session.add(
                RULPrediction(
                    rul_prediction_id=uuid4(),
                    valve_id=valve.valve_id,
                    ai_prediction_id=matching_onnx.prediction_id,
                    degradation_assessment_id=deg_row.assessment_id,
                    prediction_timestamp=now_utc,
                    predicted_rul_value=_dec(float(inference.rul.predicted_rul_days), 4),
                    rul_unit="DAYS",
                    prediction_horizon=_dec(730.0, 4),
                    failure_criterion=inference.rul.failure_criterion,
                    lower_uncertainty_bound=_dec(float(inference.rul.lower_bound_days), 4),
                    upper_uncertainty_bound=_dec(float(inference.rul.upper_bound_days), 4),
                    confidence_level=_dec(inference.rul.confidence_level, 2),
                    model_version=active_model_ver,
                    prediction_validity_status=inference.rul.validity_status,
                    data_origin=test_rec.data_origin or "REAL",
                )
            )
        session.flush()
        return existing_preds

    for idx, visit in enumerate(visits):
        is_last = idx == (len(visits) - 1)
        test_rec = session.scalar(
            select(ValveTestRecord)
            .where(ValveTestRecord.visit_id == visit.visit_id)
            .order_by((ValveTestRecord.test_stage == "AS_FOUND").desc())
            .limit(1)
        )
        if test_rec is None:
            continue

        bench_input = test_record_to_bench_input(valve, visit, test_rec)
        inference = inf_engine.predict_for_valve_input(valve, bench_input, prev_ctx)
        _persist_inference_for_visit_test(
            session,
            valve=valve,
            visit=visit,
            test_rec=test_rec,
            inference=inference,
            models_map=models_map,
            data_origin=test_rec.data_origin or "REAL",
            update_twin=is_last,
        )
        prev_ctx = context_from_feature_row(inference.engineered_features, test_rec.test_date)

    session.flush()
    return list(
        session.scalars(
            select(AIPrediction)
            .where(AIPrediction.valve_id == valve.valve_id)
            .order_by(AIPrediction.prediction_timestamp.desc())
        ).all()
    )
