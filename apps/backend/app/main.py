from __future__ import annotations

import os
import re
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from decimal import Decimal
from typing import Annotated, Any, AsyncIterator
from uuid import UUID, uuid4

from fastapi import Depends, FastAPI, HTTPException, Query, status
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import and_, func, or_, select, text
from sqlalchemy.orm import Session

from app.deps import get_ai_engine, get_db
from app.models import (
    DegradationAssessment,
    DigitalTwinState,
    DigitalValvePassport,
    EdgeDevice,
    MaintenanceRecommendation,
    RULPrediction,
    SyncLog,
    Valve,
    ValveTestRecord,
    WorkshopVisit,
)
from app.schemas import (
    BackfillPredictionResponse,
    BenchTestPayload,
    BenchTestRecordOut,
    CloudPullRequest,
    CloudPullResponse,
    CloudSyncPushRequest,
    CloudSyncPushResponse,
    HealthResponse,
    HistoricalBackfillRequest,
    InferenceResultOut,
    PassportCreateRequest,
    PassportDetailResponse,
    PassportSummary,
    PhysicsPlausibilityOut,
    PredictionOut,
    RecommendationDecisionRequest,
    RecommendationOut,
    RecommendationSummaryOut,
    RULPredictionOut,
    RULSummaryOut,
    StatelessPredictRequest,
    SyncAckRequest,
    SyncAckResponse,
    SyncExportBundle,
    SyncImportRequest,
    SyncImportResponse,
    SyncPreviewResponse,
    SyncStatusResponse,
    TwinStateSummary,
    ValveListItem,
    ValveSummary,
    VisitPredictionResponse,
    VisitWithTestOut,
)
from app.services.features import (
    BenchTestInput,
    PreviousVisitContext,
    compute_feature_row,
    parse_valve_size,
)
from app.services.inference import (
    EdgeInferenceEngine,
    PersistedVisitPrediction,
    backfill_historical_tests_and_infer,
    ensure_predictions_for_existing_history,
    get_inference_engine,
    record_new_test_and_infer,
)
from app.services.physics import evaluate_physics_plausibility
from app.services.sync import (
    acknowledge_sync_batch,
    cloud_pull_state,
    cloud_push_bundle,
    export_delta_bundle,
    get_sync_status,
    import_cloud_bundle,
    preview_pending_delta,
)

DbDep = Annotated[Session, Depends(get_db)]
EngineDep = Annotated[EdgeInferenceEngine, Depends(get_ai_engine)]


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    # Pre-warm ONNX Runtime + scikit-learn models at server boot for sub-10ms workshop inference
    get_inference_engine()
    yield


app = FastAPI(
    title="IVLMF Edge Backend & AI Inference API",
    description=(
        "Offline-first Jetson Orin Nano backend serving Digital Valve Passports, "
        "ONNX + scikit-learn Edge AI inference over local Wi-Fi, and Tablet data-mule Cloud Sync."
    ),
    version="0.1.0",
    lifespan=lifespan,
)

_raw_origins = os.getenv("CORS_ORIGINS", "*")
_origins = [o.strip() for o in _raw_origins.split(",") if o.strip()] or ["*"]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_origins,
    allow_credentials=_origins != ["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# --- Serialization Helpers ---


def _f(val: Decimal | float | None) -> float | None:
    return float(val) if val is not None else None


def _to_inference_out(res_obj: PersistedVisitPrediction) -> VisitPredictionResponse:
    inf = res_obj.inference
    inf_dict = inf.to_dict()
    return VisitPredictionResponse(
        visit_id=res_obj.visit_id,
        visit_number=res_obj.visit_number,
        test_id=res_obj.test_id,
        primary_prediction_id=res_obj.primary_prediction_id,
        recommendation_id=res_obj.recommendation_id,
        twin_state_version=res_obj.twin_state_version,
        inference=InferenceResultOut(
            health_index_onnx=inf.health_index_onnx,
            health_index_gbdt=inf.health_index_gbdt,
            fused_health_index=inf.fused_health_index,
            predicted_condition=inf.predicted_condition,
            condition_confidence=inf.condition_confidence,
            condition_probabilities=inf.condition_probabilities,
            next_visit_failure_prob=inf.next_visit_failure_prob,
            is_anomaly=inf.is_anomaly,
            anomaly_score=inf.anomaly_score,
            is_cold_start=inf.is_cold_start,
            visit_number=inf.visit_number,
            execution_provider=inf.execution_provider,
            inference_latency_ms=inf.inference_latency_ms,
            engineered_features=inf_dict["engineered_features"],
            recommendation=RecommendationSummaryOut(
                recommended_action=inf.recommendation.recommended_action,
                risk_priority=inf.recommendation.risk_priority,
                due_in_days=inf.recommendation.due_in_days,
                technical_justification=inf.recommendation.technical_justification,
            ),
            rul=RULSummaryOut(
                predicted_rul_days=inf.rul.predicted_rul_days,
                predicted_rul_months=inf.rul.predicted_rul_months,
                lower_bound_days=inf.rul.lower_bound_days,
                upper_bound_days=inf.rul.upper_bound_days,
                confidence_level=inf.rul.confidence_level,
                degradation_rate_per_day=inf.rul.degradation_rate_per_day,
                degradation_indicator=inf.rul.degradation_indicator,
                failure_threshold_hi=inf.rul.failure_threshold_hi,
                validity_status=inf.rul.validity_status,
                failure_criterion=inf.rul.failure_criterion,
            ),
            physics=PhysicsPlausibilityOut(**inf_dict["physics"]),
        ),
    )


def _payload_to_bench_input(payload: BenchTestPayload) -> BenchTestInput:
    return BenchTestInput(
        set_pressure=payload.set_pressure,
        pop_1=payload.pop_1,
        pop_2=payload.pop_2,
        reseat_pressure=payload.reseat_pressure,
        hgt_1=payload.hgt_1,
        hgt_2=payload.hgt_2,
        pop_1_text_fail_flag=payload.pop_1_text_fail_flag,
        pop_2_text_fail_flag=payload.pop_2_text_fail_flag,
        hgt_2_text_fail_flag=payload.hgt_2_text_fail_flag,
        remarks=payload.remarks,
        test_date=payload.test_date,
    )


def _resolve_passport_and_valve(
    session: Session,
    identifier: str,
) -> tuple[DigitalValvePassport, Valve]:
    clean = identifier.strip()
    if not clean:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Empty identifier")

    # 1. Try UUID lookup (passport_id or valve_id)
    try:
        as_uuid = UUID(clean)
        p_by_id = session.get(DigitalValvePassport, as_uuid)
        if p_by_id is not None:
            v = session.get(Valve, p_by_id.valve_id)
            if v is not None:
                return p_by_id, v
        v_by_id = session.get(Valve, as_uuid)
        if v_by_id is not None:
            p_for_v = session.scalar(
                select(DigitalValvePassport).where(
                    DigitalValvePassport.valve_id == v_by_id.valve_id
                )
            )
            if p_for_v is not None:
                return p_for_v, v_by_id
    except ValueError:
        pass

    # 2. Try exact QR URI or stripped passport token
    stripped = clean
    if stripped.lower().startswith("ivlmf://passport/"):
        stripped = stripped[len("ivlmf://passport/") :].strip()

    upper_token = stripped.upper()
    passport = session.scalar(
        select(DigitalValvePassport).where(
            or_(
                DigitalValvePassport.qr_code_value == clean,
                func.upper(DigitalValvePassport.passport_number) == upper_token,
            )
        )
    )
    if passport is not None:
        valve = session.get(Valve, passport.valve_id)
        if valve is not None:
            return passport, valve

    # 3. Try valve_tag or secondary_reference (e.g. "IVLMF-000001", "RV-1936", "1936", or legacy "DVP-RV-1936")
    lookup_base = upper_token[4:] if upper_token.startswith("DVP-") else upper_token
    candidates = [upper_token, lookup_base]
    if (
        not lookup_base.startswith("RV-")
        and not lookup_base.startswith("SN-")
        and not lookup_base.startswith("IVLMF-")
    ):
        candidates.append(f"RV-{lookup_base}")

    valve = session.scalar(
        select(Valve).where(
            or_(
                func.upper(Valve.valve_tag).in_(candidates),
                func.upper(Valve.secondary_reference).in_(candidates),
            )
        )
    )
    if valve is not None:
        passport = session.scalar(
            select(DigitalValvePassport).where(DigitalValvePassport.valve_id == valve.valve_id)
        )
        if passport is not None:
            return passport, valve

    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail=f"No Digital Valve Passport found for '{identifier}'",
    )


def _build_passport_detail(
    session: Session,
    passport: DigitalValvePassport,
    valve: Valve,
    engine: EdgeInferenceEngine,
) -> PassportDetailResponse:
    now_utc = datetime.now(timezone.utc)
    passport.last_accessed_at = now_utc

    visits = list(
        session.scalars(
            select(WorkshopVisit)
            .where(WorkshopVisit.valve_id == valve.valve_id)
            .order_by(WorkshopVisit.visit_number.asc())
        ).all()
    )
    has_history = len(visits) > 0

    if has_history:
        preds = ensure_predictions_for_existing_history(
            session, valve=valve, engine=engine
        )
        session.commit()
        hint = (
            "Passport has historical records and AI predictions. "
            "Review predictions or log a new bench test."
        )
    else:
        session.commit()
        preds = []
        hint = (
            "No visit history yet. Operator can backfill historical test records "
            "or input a new bench test directly for cold-start AI inference."
        )

    visits_out: list[VisitWithTestOut] = []
    for w in visits:
        test_rec = session.scalar(
            select(ValveTestRecord)
            .where(ValveTestRecord.visit_id == w.visit_id)
            .order_by((ValveTestRecord.test_stage == "AS_FOUND").desc())
            .limit(1)
        )
        bench_out = (
            BenchTestRecordOut(
                test_id=test_rec.test_id,
                visit_id=test_rec.visit_id,
                test_stage=test_rec.test_stage,
                test_type=test_rec.test_type,
                test_date=test_rec.test_date,
                required_set_pressure=_f(test_rec.required_set_pressure),
                pop_1_pressure=_f(test_rec.pop_1_pressure),
                pop_2_pressure=_f(test_rec.pop_2_pressure),
                reseat_pressure=_f(test_rec.reseat_pressure),
                height_1_mm=_f(test_rec.height_1_mm),
                height_2_mm=_f(test_rec.height_2_mm),
                pop_1_text_fail_flag=bool(test_rec.pop_1_text_fail_flag),
                pop_2_text_fail_flag=bool(test_rec.pop_2_text_fail_flag),
                hgt_2_text_fail_flag=bool(test_rec.hgt_2_text_fail_flag),
                remarks=test_rec.remarks,
                test_result=test_rec.test_result,
                data_origin=test_rec.data_origin,
            )
            if test_rec is not None
            else None
        )
        visits_out.append(
            VisitWithTestOut(
                visit_id=w.visit_id,
                valve_id=w.valve_id,
                visit_number=w.visit_number,
                work_order_number=w.work_order_number,
                removal_reason=w.removal_reason,
                date_received=w.date_received,
                date_completed=w.date_completed,
                disposition=w.disposition,
                notes=w.notes,
                bench_test=bench_out,
            )
        )

    twin = session.scalar(
        select(DigitalTwinState).where(DigitalTwinState.valve_id == valve.valve_id)
    )
    recs = list(
        session.scalars(
            select(MaintenanceRecommendation)
            .where(MaintenanceRecommendation.valve_id == valve.valve_id)
            .order_by(MaintenanceRecommendation.recommendation_timestamp.desc())
        ).all()
    )
    rul_rows = list(
        session.scalars(
            select(RULPrediction)
            .where(RULPrediction.valve_id == valve.valve_id)
            .order_by(RULPrediction.prediction_timestamp.desc())
        ).all()
    )
    deg_rows = {
        d.assessment_id: d
        for d in session.scalars(
            select(DegradationAssessment).where(
                DegradationAssessment.valve_id == valve.valve_id
            )
        ).all()
    }
    visit_num_by_id = {w.visit_id: w.visit_number for w in visits}
    rul_out_list: list[RULPredictionOut] = []
    for r_row in rul_rows:
        deg = (
            deg_rows.get(r_row.degradation_assessment_id)
            if r_row.degradation_assessment_id
            else None
        )
        v_id = deg.visit_id if deg is not None else None
        v_num = visit_num_by_id.get(v_id) if v_id is not None else None
        rul_days_int = int(round(_f(r_row.predicted_rul_value) or 0))
        rul_out_list.append(
            RULPredictionOut(
                rul_prediction_id=r_row.rul_prediction_id,
                valve_id=r_row.valve_id,
                visit_id=v_id,
                visit_number=v_num,
                ai_prediction_id=r_row.ai_prediction_id,
                degradation_assessment_id=r_row.degradation_assessment_id,
                prediction_timestamp=r_row.prediction_timestamp,
                predicted_rul_days=rul_days_int,
                predicted_rul_months=round(rul_days_int / 30.44, 1),
                rul_unit=r_row.rul_unit or "DAYS",
                lower_bound_days=int(round(_f(r_row.lower_uncertainty_bound) or 0)),
                upper_bound_days=int(round(_f(r_row.upper_uncertainty_bound) or 0)),
                confidence_level=_f(r_row.confidence_level) or 90.0,
                degradation_rate_per_day=(
                    _f(deg.predicted_degradation_rate) if deg is not None else None
                ),
                failure_criterion=r_row.failure_criterion,
                model_version=r_row.model_version,
                prediction_validity_status=r_row.prediction_validity_status,
            )
        )

    visit_reseat_by_id: dict[str, float | None] = {
        str(v.visit_id): (v.bench_test.reseat_pressure if v.bench_test is not None else None)
        for v in visits_out
    }

    def _enrich_pred_ref(raw_ref: dict[str, Any] | None) -> dict[str, Any] | None:
        if not isinstance(raw_ref, dict):
            return raw_ref
        if "physics" in raw_ref or not isinstance(raw_ref.get("features"), dict):
            return raw_ref
        feat_copy = dict(raw_ref["features"])
        vid = str(raw_ref.get("visit_id") or "")
        if feat_copy.get("reseat_pressure") is None and vid in visit_reseat_by_id:
            feat_copy["reseat_pressure"] = visit_reseat_by_id[vid]
        phys_summary = evaluate_physics_plausibility(feat_copy)
        return {**raw_ref, "physics": phys_summary.to_dict()}

    return PassportDetailResponse(
        valve=ValveSummary(
            valve_id=valve.valve_id,
            valve_tag=valve.valve_tag,
            secondary_reference=valve.secondary_reference,
            manufacturer=valve.manufacturer,
            model_number=valve.model_number,
            serial_number=valve.serial_number,
            valve_type=valve.valve_type,
            valve_size=valve.valve_size,
            orifice_designation=valve.orifice_designation,
            service_fluid=valve.service_fluid,
            set_pressure=_f(valve.set_pressure),
            pressure_unit=valve.pressure_unit,
            installation_location=valve.installation_location,
            operational_status=valve.operational_status,
            created_at=valve.created_at,
            updated_at=valve.updated_at,
        ),
        passport=PassportSummary(
            passport_id=passport.passport_id,
            valve_id=passport.valve_id,
            passport_number=passport.passport_number,
            qr_code_value=passport.qr_code_value,
            passport_status=passport.passport_status,
            passport_version=passport.passport_version,
            created_at=passport.created_at,
            last_accessed_at=passport.last_accessed_at,
        ),
        has_history=has_history,
        next_action_hint=hint,
        twin_state=(
            TwinStateSummary(
                twin_state_id=twin.twin_state_id,
                valve_id=twin.valve_id,
                operational_status=twin.operational_status,
                health_score=_f(twin.health_score),
                degradation_indicator=_f(twin.degradation_indicator),
                state_version=twin.state_version,
                state_source=twin.state_source,
                state_timestamp=twin.state_timestamp,
                updated_at=twin.updated_at,
            )
            if twin is not None
            else None
        ),
        visits=visits_out,
        predictions=[
            PredictionOut(
                prediction_id=p.prediction_id,
                valve_id=p.valve_id,
                model_id=p.model_id,
                prediction_timestamp=p.prediction_timestamp,
                prediction_type=p.prediction_type,
                predicted_class=p.predicted_class,
                confidence_score=_f(p.confidence_score),
                predicted_value=_f(p.predicted_value),
                predicted_unit=p.predicted_unit,
                inference_latency_ms=_f(p.inference_latency_ms),
                input_data_reference=_enrich_pred_ref(p.input_data_reference),
                prediction_status=p.prediction_status,
                expert_review_status=p.expert_review_status,
                data_origin=p.data_origin,
            )
            for p in preds
        ],
        rul_predictions=rul_out_list,
        recommendations=[
            RecommendationOut(
                recommendation_id=r.recommendation_id,
                valve_id=r.valve_id,
                visit_id=r.visit_id,
                prediction_id=r.prediction_id,
                recommendation_timestamp=r.recommendation_timestamp,
                recommended_action=r.recommended_action,
                technical_justification=r.technical_justification,
                risk_priority=r.risk_priority,
                recommended_due_date=r.recommended_due_date,
                decision_status=r.decision_status,
                decision_comments=r.decision_comments,
            )
            for r in recs
        ],
    )


# --- Endpoints ---


@app.get("/api/health", response_model=HealthResponse, tags=["System"])
def health_check(engine: EngineDep, session: DbDep) -> HealthResponse:
    db_ok = False
    db_err: str | None = None
    edge_name: str | None = None
    last_sync: datetime | None = None

    try:
        session.execute(text("SELECT 1"))
        db_ok = True
        edge_dev = session.scalar(
            select(EdgeDevice).where(EdgeDevice.device_type == "Edge computer").limit(1)
        )
        edge_name = edge_dev.device_name if edge_dev else None
        last_sync = session.scalar(
            select(SyncLog.sync_completed_at)
            .where(SyncLog.sync_status == "COMPLETED")
            .order_by(SyncLog.sync_completed_at.desc())
            .limit(1)
        )
    except Exception as exc:  # noqa: BLE001
        db_err = str(exc)

    return HealthResponse(
        status="ok" if db_ok else "degraded",
        database_connected=db_ok,
        database_error=db_err,
        ai_engine=engine.status_summary(),
        edge_device_name=edge_name,
        last_cloud_sync_at=last_sync,
    )


@app.get("/api/valves", response_model=list[ValveListItem], tags=["Valves & Passports"])
def list_valves(
    session: DbDep,
    q: str | None = Query(default=None, description="Search by valve tag, passport number, or make"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> list[ValveListItem]:
    stmt = (
        select(Valve, DigitalValvePassport, DigitalTwinState)
        .outerjoin(DigitalValvePassport, DigitalValvePassport.valve_id == Valve.valve_id)
        .outerjoin(DigitalTwinState, DigitalTwinState.valve_id == Valve.valve_id)
        .where(
            ~Valve.valve_tag.ilike("SN-%"),
            ~Valve.valve_tag.ilike("ROW-%"),
            or_(
                Valve.secondary_reference.is_(None),
                and_(
                    ~Valve.secondary_reference.ilike("SN-%"),
                    ~Valve.secondary_reference.ilike("ROW-%"),
                ),
            ),
        )
    )
    if q:
        pattern = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                Valve.valve_tag.ilike(pattern),
                Valve.secondary_reference.ilike(pattern),
                Valve.manufacturer.ilike(pattern),
                Valve.serial_number.ilike(pattern),
                DigitalValvePassport.passport_number.ilike(pattern),
            )
        )
    stmt = stmt.order_by(Valve.valve_tag.asc()).offset(offset).limit(limit)
    rows = session.execute(stmt).all()

    valve_ids = [valve.valve_id for valve, _, _ in rows]
    visit_counts_map: dict[UUID, int] = {}
    if valve_ids:
        count_rows = session.execute(
            select(WorkshopVisit.valve_id, func.count())
            .where(WorkshopVisit.valve_id.in_(valve_ids))
            .group_by(WorkshopVisit.valve_id)
        ).all()
        visit_counts_map = {v_id: int(cnt) for v_id, cnt in count_rows}

    out: list[ValveListItem] = []
    for valve, passport, twin in rows:
        v_count = visit_counts_map.get(valve.valve_id, 0)
        out.append(
            ValveListItem(
                valve_id=valve.valve_id,
                valve_tag=valve.valve_tag,
                secondary_reference=valve.secondary_reference,
                passport_id=passport.passport_id if passport else None,
                passport_number=passport.passport_number if passport else None,
                manufacturer=valve.manufacturer,
                valve_size=valve.valve_size,
                set_pressure=_f(valve.set_pressure),
                operational_status=valve.operational_status,
                health_score=_f(twin.health_score) if twin else None,
                visit_count=v_count,
            )
        )
    return out


def _next_auto_valve_tag(session: Session) -> str:
    tags = session.scalars(
        select(Valve.valve_tag).where(Valve.valve_tag.ilike("IVLMF-%"))
    ).all()
    max_num = 0
    for t in tags:
        m = re.match(r"^IVLMF-(\d+)$", str(t).strip().upper())
        if m:
            max_num = max(max_num, int(m.group(1)))
    return f"IVLMF-{max_num + 1:06d}"


def _compose_valve_size(
    valve_size: str | None,
    inlet_size: str | None,
    outlet_size: str | None,
    orifice: str | None,
) -> str | None:
    if valve_size and valve_size.strip():
        return valve_size.strip()
    inlet = inlet_size.strip() if inlet_size else ""
    outlet = outlet_size.strip() if outlet_size else ""
    orf = orifice.strip().upper() if orifice else ""
    if inlet and outlet and re.match(r"^[D-T]$", orf):
        return f"{inlet}{orf}{outlet}"
    if inlet and outlet:
        return f"{inlet}x{outlet}"
    return inlet or outlet or None


@app.post(
    "/api/passports",
    response_model=PassportDetailResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["Valves & Passports"],
)
def create_passport(
    req: PassportCreateRequest,
    session: DbDep,
    engine: EngineDep,
) -> PassportDetailResponse:
    tag = req.valve_tag.strip() if req.valve_tag and req.valve_tag.strip() else _next_auto_valve_tag(session)
    existing_valve = session.scalar(
        select(Valve).where(func.upper(Valve.valve_tag) == tag.upper())
    )
    if existing_valve is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Valve with tag '{tag}' already exists.",
        )

    if req.serial_number:
        dup_sn = session.scalar(
            select(Valve).where(Valve.serial_number == req.serial_number.strip())
        )
        if dup_sn is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Serial number '{req.serial_number}' is already assigned to valve '{dup_sn.valve_tag}'.",
            )

    passport_num = (req.passport_number or f"DVP-{tag}").strip()
    dup_passport = session.scalar(
        select(DigitalValvePassport).where(
            func.upper(DigitalValvePassport.passport_number) == passport_num.upper()
        )
    )
    if dup_passport is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Passport number '{passport_num}' already exists.",
        )

    orifice = req.orifice_designation.strip().upper() if req.orifice_designation and req.orifice_designation.strip() else None
    composed_size = _compose_valve_size(req.valve_size, req.inlet_size, req.outlet_size, orifice)
    if not orifice and composed_size:
        _, _, parsed_orifice = parse_valve_size(composed_size)
        if parsed_orifice != "NONE":
            orifice = parsed_orifice

    now_utc = datetime.now(timezone.utc)
    valve = Valve(
        valve_id=uuid4(),
        valve_tag=tag,
        secondary_reference=req.secondary_reference.strip() if req.secondary_reference else None,
        manufacturer=req.manufacturer,
        model_number=req.model_number,
        serial_number=req.serial_number.strip() if req.serial_number else None,
        valve_type=req.valve_type,
        valve_size=composed_size,
        pressure_class=req.pressure_class,
        orifice_designation=orifice,
        service_fluid=req.service_fluid,
        set_pressure=Decimal(f"{req.set_pressure:.4f}") if req.set_pressure is not None else None,
        pressure_unit=req.pressure_unit or "barg",
        installation_location=req.installation_location,
        operational_status="IN_MAINTENANCE",
        created_at=now_utc,
        updated_at=now_utc,
    )
    passport = DigitalValvePassport(
        passport_id=uuid4(),
        valve_id=valve.valve_id,
        passport_number=passport_num,
        qr_code_value=req.qr_code_value or f"ivlmf://passport/{passport_num}",
        passport_status="ACTIVE",
        created_at=now_utc,
        last_accessed_at=now_utc,
        passport_version=1,
    )
    session.add(valve)
    session.flush()
    session.add(passport)
    session.commit()

    return _build_passport_detail(session, passport, valve, engine)


@app.get(
    "/api/passports/lookup",
    response_model=PassportDetailResponse,
    tags=["Valves & Passports"],
)
def lookup_passport_by_qr_or_code(
    session: DbDep,
    engine: EngineDep,
    code: str = Query(..., description="Scanned QR URI, passport number, valve tag, or UUID"),
) -> PassportDetailResponse:
    passport, valve = _resolve_passport_and_valve(session, code)
    return _build_passport_detail(session, passport, valve, engine)


@app.get(
    "/api/passports/{identifier}",
    response_model=PassportDetailResponse,
    tags=["Valves & Passports"],
)
def get_passport_detail(
    identifier: str,
    session: DbDep,
    engine: EngineDep,
) -> PassportDetailResponse:
    passport, valve = _resolve_passport_and_valve(session, identifier)
    return _build_passport_detail(session, passport, valve, engine)


@app.post(
    "/api/passports/{identifier}/backfill",
    response_model=BackfillPredictionResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["Bench Tests & Edge AI"],
)
def backfill_passport_history(
    identifier: str,
    req: HistoricalBackfillRequest,
    session: DbDep,
    engine: EngineDep,
) -> BackfillPredictionResponse:
    """Case 2: Backfill 1+ historical bench-test records chronologically and run Edge AI."""
    passport, valve = _resolve_passport_and_valve(session, identifier)

    for rec in req.records:
        if rec.set_pressure is None and valve.set_pressure is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="set_pressure is required when the valve has no default set_pressure.",
            )

    inputs = [_payload_to_bench_input(rec) for rec in req.records]
    persisted = backfill_historical_tests_and_infer(
        session,
        valve=valve,
        historical_inputs=inputs,
        engine=engine,
        data_origin=req.data_origin,
    )
    session.commit()

    return BackfillPredictionResponse(
        valve_id=valve.valve_id,
        passport_id=passport.passport_id,
        records_processed=len(persisted),
        results=[_to_inference_out(item) for item in persisted],
    )


@app.post(
    "/api/passports/{identifier}/tests",
    response_model=VisitPredictionResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["Bench Tests & Edge AI"],
)
def submit_new_bench_test_and_infer(
    identifier: str,
    payload: BenchTestPayload,
    session: DbDep,
    engine: EngineDep,
) -> VisitPredictionResponse:
    """Case 1 follow-up OR Case 3 cold-start: Record a new bench test and run Edge AI."""
    _, valve = _resolve_passport_and_valve(session, identifier)
    if payload.set_pressure is None and valve.set_pressure is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="set_pressure must be provided when valve.set_pressure is unset.",
        )

    persisted = record_new_test_and_infer(
        session,
        valve=valve,
        test_input=_payload_to_bench_input(payload),
        engine=engine,
        data_origin=payload.data_origin,
        work_order_number=payload.work_order_number,
        removal_reason=payload.removal_reason,
        notes=payload.notes,
    )
    session.commit()
    return _to_inference_out(persisted)


@app.post(
    "/api/predict/preview",
    response_model=InferenceResultOut,
    tags=["Bench Tests & Edge AI"],
)
def stateless_predict_preview(
    req: StatelessPredictRequest,
    engine: EngineDep,
) -> InferenceResultOut:
    """Run stateless Edge AI preview on bench-test numbers without writing to PostgreSQL."""
    prev_ctx = (
        PreviousVisitContext(
            abs_first_pop_drift_pct=req.prev_abs_first_pop_drift_pct,
            hgt_2=req.prev_hgt_2,
            test_date=req.prev_test_date,
        )
        if (
            req.prev_abs_first_pop_drift_pct is not None
            or req.prev_hgt_2 is not None
            or req.prev_test_date is not None
        )
        else None
    )
    features = compute_feature_row(
        valve_size=req.valve_size,
        orifice_designation=req.orifice_designation,
        manufacturer=req.manufacturer,
        test_input=BenchTestInput(
            set_pressure=req.set_pressure,
            pop_1=req.pop_1,
            pop_2=req.pop_2,
            reseat_pressure=req.reseat_pressure,
            hgt_1=req.hgt_1,
            hgt_2=req.hgt_2,
            pop_1_text_fail_flag=req.pop_1_text_fail_flag,
            pop_2_text_fail_flag=req.pop_2_text_fail_flag,
            hgt_2_text_fail_flag=req.hgt_2_text_fail_flag,
            remarks=req.remarks,
            test_date=req.test_date,
            visit_number=req.visit_number,
        ),
        prev_context=prev_ctx,
    )
    inf = engine.predict_from_features(features)
    inf_dict = inf.to_dict()
    return InferenceResultOut(
        health_index_onnx=inf.health_index_onnx,
        health_index_gbdt=inf.health_index_gbdt,
        fused_health_index=inf.fused_health_index,
        predicted_condition=inf.predicted_condition,
        condition_confidence=inf.condition_confidence,
        condition_probabilities=inf.condition_probabilities,
        next_visit_failure_prob=inf.next_visit_failure_prob,
        is_anomaly=inf.is_anomaly,
        anomaly_score=inf.anomaly_score,
        is_cold_start=inf.is_cold_start,
        visit_number=inf.visit_number,
        execution_provider=inf.execution_provider,
        inference_latency_ms=inf.inference_latency_ms,
        engineered_features=inf_dict["engineered_features"],
        recommendation=RecommendationSummaryOut(
            recommended_action=inf.recommendation.recommended_action,
            risk_priority=inf.recommendation.risk_priority,
            due_in_days=inf.recommendation.due_in_days,
            technical_justification=inf.recommendation.technical_justification,
        ),
        rul=RULSummaryOut(
            predicted_rul_days=inf.rul.predicted_rul_days,
            predicted_rul_months=inf.rul.predicted_rul_months,
            lower_bound_days=inf.rul.lower_bound_days,
            upper_bound_days=inf.rul.upper_bound_days,
            confidence_level=inf.rul.confidence_level,
            degradation_rate_per_day=inf.rul.degradation_rate_per_day,
            degradation_indicator=inf.rul.degradation_indicator,
            failure_threshold_hi=inf.rul.failure_threshold_hi,
            validity_status=inf.rul.validity_status,
            failure_criterion=inf.rul.failure_criterion,
        ),
        physics=PhysicsPlausibilityOut(**inf_dict["physics"]),
    )


@app.patch(
    "/api/recommendations/{recommendation_id}",
    response_model=RecommendationOut,
    tags=["Bench Tests & Edge AI"],
)
def update_recommendation_decision(
    recommendation_id: UUID,
    req: RecommendationDecisionRequest,
    session: DbDep,
) -> RecommendationOut:
    rec = session.get(MaintenanceRecommendation, recommendation_id)
    if rec is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Recommendation '{recommendation_id}' not found.",
        )
    rec.decision_status = req.decision_status
    rec.decision_comments = req.decision_comments
    rec.decision_timestamp = datetime.now(timezone.utc)
    session.commit()

    return RecommendationOut(
        recommendation_id=rec.recommendation_id,
        valve_id=rec.valve_id,
        visit_id=rec.visit_id,
        prediction_id=rec.prediction_id,
        recommendation_timestamp=rec.recommendation_timestamp,
        recommended_action=rec.recommended_action,
        technical_justification=rec.technical_justification,
        risk_priority=rec.risk_priority,
        recommended_due_date=rec.recommended_due_date,
        decision_status=rec.decision_status,
        decision_comments=rec.decision_comments,
    )


# --- Tablet Data-Mule Cloud Sync Endpoints ---


@app.get("/api/sync/status", response_model=SyncStatusResponse, tags=["Tablet Cloud Sync"])
def sync_status_endpoint(session: DbDep) -> SyncStatusResponse:
    return get_sync_status(session)


@app.get("/api/sync/preview", response_model=SyncPreviewResponse, tags=["Tablet Cloud Sync"])
def sync_preview_endpoint(
    session: DbDep,
    limit: int = Query(default=10, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> SyncPreviewResponse:
    return preview_pending_delta(session, limit=limit, offset=offset)


@app.get("/api/sync/export", response_model=SyncExportBundle, tags=["Tablet Cloud Sync"])
def sync_export_endpoint(
    session: DbDep,
    since: datetime | None = Query(
        default=None,
        description="ISO-8601 timestamp; defaults to last completed upload timestamp",
    ),
) -> SyncExportBundle:
    return export_delta_bundle(session, since=since)


@app.post("/api/sync/ack", response_model=SyncAckResponse, tags=["Tablet Cloud Sync"])
def sync_ack_endpoint(req: SyncAckRequest, session: DbDep) -> SyncAckResponse:
    try:
        return acknowledge_sync_batch(session, req)
    except LookupError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@app.post("/api/sync/import", response_model=SyncImportResponse, tags=["Tablet Cloud Sync"])
def sync_import_endpoint(req: SyncImportRequest, session: DbDep) -> SyncImportResponse:
    return import_cloud_bundle(session, req)


# --- Cloud Authority Endpoints (Git-Style Pull-Before-Push & ID Conflict Resolution) ---


@app.post("/api/sync/pull", response_model=CloudPullResponse, tags=["Cloud Sync Authority"])
def cloud_sync_pull_post(req: CloudPullRequest, session: DbDep) -> CloudPullResponse:
    """Pull cloud head, detect IVLMF-XXXXXX tag conflicts across offline workbenches, and fetch peer delta."""
    return cloud_pull_state(session, req)


@app.get("/api/sync/pull", response_model=CloudPullResponse, tags=["Cloud Sync Authority"])
def cloud_sync_pull_get(
    session: DbDep,
    since: datetime | None = Query(default=None),
    tablet_device_name: str | None = Query(default=None),
) -> CloudPullResponse:
    """Read cloud head sequence and peer delta without candidate valves."""
    return cloud_pull_state(
        session,
        CloudPullRequest(since=since, tablet_device_name=tablet_device_name),
    )


@app.post("/api/sync", response_model=CloudSyncPushResponse, tags=["Cloud Sync Authority"])
@app.post("/api/sync/push", response_model=CloudSyncPushResponse, tags=["Cloud Sync Authority"])
def cloud_sync_push_endpoint(
    req: CloudSyncPushRequest,
    session: DbDep,
) -> CloudSyncPushResponse:
    """Atomically merge a workbench bundle into Cloud, rearranging colliding IVLMF-XXXXXX IDs if needed."""
    return cloud_push_bundle(session, req)
