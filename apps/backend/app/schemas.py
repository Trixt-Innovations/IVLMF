from __future__ import annotations

from datetime import date, datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


# --- System & Edge Health ---


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded"]
    service: str = "ivlmf-edge-backend"
    database_connected: bool
    database_error: str | None = None
    ai_engine: dict[str, Any]
    edge_device_name: str | None = None
    last_cloud_sync_at: datetime | None = None


# --- Valves & Digital Valve Passports ---


class PassportCreateRequest(BaseModel):
    valve_tag: str | None = Field(
        default=None,
        max_length=100,
        examples=["IVLMF-000001"],
        description="Auto-generated as IVLMF-XXXXXX if omitted",
    )
    secondary_reference: str | None = Field(
        default=None, max_length=100, examples=["RV-2048"]
    )
    passport_number: str | None = Field(
        default=None,
        max_length=100,
        description="Defaults to DVP-<valve_tag> if omitted",
    )
    qr_code_value: str | None = Field(
        default=None,
        description="Defaults to ivlmf://passport/<passport_number> if omitted",
    )
    manufacturer: str | None = Field(default=None, max_length=150, examples=["Anderson Greenwood"])
    model_number: str | None = Field(default=None, max_length=100)
    serial_number: str | None = Field(default=None, max_length=100)
    valve_type: str | None = Field(default="Pressure Relief Valve", max_length=100)
    valve_size: str | None = Field(default=None, max_length=30, examples=["2J3"])
    inlet_size: str | None = Field(default=None, max_length=20, examples=["2"])
    outlet_size: str | None = Field(default=None, max_length=20, examples=["3"])
    pressure_class: str | None = Field(default=None, max_length=30)
    orifice_designation: str | None = Field(default=None, max_length=30, examples=["J"])
    service_fluid: str | None = Field(default=None, max_length=100)
    set_pressure: float | None = Field(default=None, gt=0, examples=[35.0])
    pressure_unit: str | None = Field(default="barg", max_length=10)
    installation_location: str | None = Field(default=None)


class ValveSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    valve_id: UUID
    valve_tag: str
    secondary_reference: str | None = None
    manufacturer: str | None = None
    model_number: str | None = None
    serial_number: str | None = None
    valve_type: str | None = None
    valve_size: str | None = None
    orifice_designation: str | None = None
    service_fluid: str | None = None
    set_pressure: float | None = None
    pressure_unit: str | None = None
    installation_location: str | None = None
    operational_status: str
    created_at: datetime
    updated_at: datetime


class PassportSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    passport_id: UUID
    valve_id: UUID
    passport_number: str | None = None
    qr_code_value: str | None = None
    passport_status: str
    passport_version: int | None = None
    created_at: datetime
    last_accessed_at: datetime | None = None


class ValveListItem(BaseModel):
    valve_id: UUID
    valve_tag: str
    secondary_reference: str | None = None
    passport_id: UUID | None = None
    passport_number: str | None = None
    manufacturer: str | None = None
    valve_size: str | None = None
    set_pressure: float | None = None
    operational_status: str
    health_score: float | None = None
    visit_count: int = 0


class TwinStateSummary(BaseModel):
    twin_state_id: UUID
    valve_id: UUID
    operational_status: str | None = None
    health_score: float | None = None
    degradation_indicator: float | None = None
    state_version: int
    state_source: str | None = None
    state_timestamp: datetime | None = None
    updated_at: datetime | None = None


class BenchTestRecordOut(BaseModel):
    test_id: UUID
    visit_id: UUID
    test_stage: str
    test_type: str
    test_date: datetime | None = None
    required_set_pressure: float | None = None
    pop_1_pressure: float | None = None
    pop_2_pressure: float | None = None
    reseat_pressure: float | None = None
    height_1_mm: float | None = None
    height_2_mm: float | None = None
    pop_1_text_fail_flag: bool = False
    pop_2_text_fail_flag: bool = False
    hgt_2_text_fail_flag: bool = False
    remarks: str | None = None
    test_result: str | None = None
    data_origin: str


class VisitWithTestOut(BaseModel):
    visit_id: UUID
    valve_id: UUID
    visit_number: int
    work_order_number: str | None = None
    removal_reason: str | None = None
    date_received: datetime
    date_completed: datetime | None = None
    disposition: str
    notes: str | None = None
    bench_test: BenchTestRecordOut | None = None


class PredictionOut(BaseModel):
    prediction_id: UUID
    valve_id: UUID
    model_id: UUID
    prediction_timestamp: datetime | None = None
    prediction_type: str | None = None
    predicted_class: str | None = None
    confidence_score: float | None = None
    predicted_value: float | None = None
    predicted_unit: str | None = None
    inference_latency_ms: float | None = None
    input_data_reference: dict[str, Any] | None = None
    prediction_status: str | None = None
    expert_review_status: str | None = None
    data_origin: str


class RecommendationOut(BaseModel):
    recommendation_id: UUID
    valve_id: UUID
    visit_id: UUID | None = None
    prediction_id: UUID | None = None
    recommendation_timestamp: datetime | None = None
    recommended_action: str | None = None
    technical_justification: str | None = None
    risk_priority: str | None = None
    recommended_due_date: date | None = None
    decision_status: str
    decision_comments: str | None = None


class RULPredictionOut(BaseModel):
    rul_prediction_id: UUID
    valve_id: UUID
    visit_id: UUID | None = None
    visit_number: int | None = None
    ai_prediction_id: UUID | None = None
    degradation_assessment_id: UUID | None = None
    prediction_timestamp: datetime | None = None
    predicted_rul_days: int
    predicted_rul_months: float
    rul_unit: str = "DAYS"
    lower_bound_days: int = 0
    upper_bound_days: int = 0
    confidence_level: float = 90.0
    degradation_rate_per_day: float | None = None
    failure_criterion: str
    model_version: str
    prediction_validity_status: str | None = None


class PassportDetailResponse(BaseModel):
    valve: ValveSummary
    passport: PassportSummary
    has_history: bool
    next_action_hint: str
    twin_state: TwinStateSummary | None = None
    visits: list[VisitWithTestOut] = Field(default_factory=list)
    predictions: list[PredictionOut] = Field(default_factory=list)
    rul_predictions: list[RULPredictionOut] = Field(default_factory=list)
    recommendations: list[RecommendationOut] = Field(default_factory=list)


# --- Bench Test Entry, Historical Backfill & AI Prediction ---


class BenchTestPayload(BaseModel):
    set_pressure: float | None = Field(
        default=None,
        gt=0,
        description="Optional override; defaults to valve.set_pressure",
    )
    pop_1: float | None = Field(default=None, description="1st pop pressure (bar)")
    pop_2: float | None = Field(default=None, description="2nd pop pressure (bar)")
    reseat_pressure: float | None = Field(default=None, description="Reseat pressure (bar)")
    hgt_1: float | None = Field(default=None, description="1st height measurement (mm)")
    hgt_2: float | None = Field(default=None, description="2nd height measurement (mm)")
    pop_1_text_fail_flag: bool = False
    pop_2_text_fail_flag: bool = False
    hgt_2_text_fail_flag: bool = False
    remarks: str | None = None
    test_date: datetime | date | None = None
    work_order_number: str | None = None
    removal_reason: str | None = None
    notes: str | None = None
    data_origin: Literal["REAL", "MANUAL", "SIMULATED"] = "MANUAL"


class HistoricalBackfillRequest(BaseModel):
    records: list[BenchTestPayload] = Field(..., min_length=1)
    data_origin: Literal["REAL", "MANUAL", "SIMULATED"] = "MANUAL"


class StatelessPredictRequest(BaseModel):
    valve_size: str | None = Field(default=None, examples=["2J3"])
    orifice_designation: str | None = Field(default=None, examples=["J"])
    manufacturer: str | None = Field(default=None, examples=["Anderson Greenwood"])
    set_pressure: float = Field(..., gt=0, examples=[35.0])
    pop_1: float | None = None
    pop_2: float | None = None
    reseat_pressure: float | None = None
    hgt_1: float | None = None
    hgt_2: float | None = None
    pop_1_text_fail_flag: bool = False
    pop_2_text_fail_flag: bool = False
    hgt_2_text_fail_flag: bool = False
    remarks: str | None = None
    visit_number: int = Field(default=1, ge=1)
    test_date: datetime | date | None = None
    prev_abs_first_pop_drift_pct: float | None = None
    prev_hgt_2: float | None = None
    prev_test_date: datetime | date | None = None


class RecommendationSummaryOut(BaseModel):
    recommended_action: str
    risk_priority: str
    due_in_days: int
    technical_justification: str


class RULSummaryOut(BaseModel):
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


class PhysicsViolationOut(BaseModel):
    code: str
    law: str
    severity: Literal["CRITICAL", "WARNING"]
    likely_cause: Literal[
        "DATA_OR_GAUGE_ERROR",
        "MECHANICAL_FAULT",
        "EITHER_DATA_OR_MECHANICAL",
    ]
    message: str
    guidance: str


class PhysicsResidualsOut(BaseModel):
    active_pop_pressure_bar: float | None = None
    pop_to_reseat_margin_bar: float | None = None
    actual_pop_blowdown_pct: float | None = None
    pop_adjustment_delta_bar: float | None = None
    pop_adjustment_delta_pct: float | None = None
    screw_adjustment_delta_mm: float | None = None
    effective_spring_rate_bar_per_mm: float | None = None
    effective_spring_rate_pct_per_mm: float | None = None
    hooke_law_consistent: bool | None = None
    estimated_orifice_area_mm2: float | None = None
    estimated_spring_preload_kn: float | None = None


class PhysicsPlausibilityOut(BaseModel):
    status: Literal["PLAUSIBLE", "SUSPICIOUS", "IMPLAUSIBLE"]
    validity_impact: Literal["VALID", "PROVISIONAL", "INVALID"]
    primary_attribution: Literal[
        "NONE",
        "DATA_OR_GAUGE_ERROR",
        "MECHANICAL_FAULT",
        "EITHER_DATA_OR_MECHANICAL",
    ]
    checks_run: int
    summary: str
    violations: list[PhysicsViolationOut] = Field(default_factory=list)
    residuals: PhysicsResidualsOut


class InferenceResultOut(BaseModel):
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
    recommendation: RecommendationSummaryOut
    rul: RULSummaryOut
    physics: PhysicsPlausibilityOut


class VisitPredictionResponse(BaseModel):
    visit_id: UUID
    visit_number: int
    test_id: UUID
    primary_prediction_id: UUID
    recommendation_id: UUID
    twin_state_version: int
    inference: InferenceResultOut


class BackfillPredictionResponse(BaseModel):
    valve_id: UUID
    passport_id: UUID
    records_processed: int
    results: list[VisitPredictionResponse]


class RecommendationDecisionRequest(BaseModel):
    decision_status: Literal["APPROVED", "REJECTED", "DEFERRED"]
    decision_comments: str | None = None


# --- Tablet Data-Mule Cloud Sync ---


class SyncLogOut(BaseModel):
    sync_id: UUID
    sync_direction: str | None = None
    sync_started_at: datetime | None = None
    sync_completed_at: datetime | None = None
    records_processed: int | None = None
    records_succeeded: int | None = None
    records_failed: int | None = None
    valves_count: int = 0
    sync_status: str | None = None
    cloud_reference: str | None = None


class SyncStatusResponse(BaseModel):
    edge_device_name: str
    edge_device_status: str
    last_completed_upload_at: datetime | None = None
    last_completed_download_at: datetime | None = None
    pending_changes_since_last_upload: dict[str, int]
    recent_sync_logs: list[SyncLogOut]
    active_dataset_version: str | None = None
    active_dataset_item_count: int = 0
    archived_dataset_versions: list[str] = Field(default_factory=list)
    active_model_version: str | None = None
    archived_model_versions: list[str] = Field(default_factory=list)


class SyncPreviewItemOut(BaseModel):
    test_id: UUID
    visit_id: UUID
    valve_id: UUID
    valve_tag: str
    secondary_reference: str | None = None
    passport_number: str | None = None
    manufacturer: str | None = None
    visit_number: int
    test_date: datetime | None = None
    required_set_pressure: float | None = None
    pop_1_pressure: float | None = None
    pop_2_pressure: float | None = None
    reseat_pressure: float | None = None
    test_result: str | None = None
    predicted_condition: str | None = None
    recommended_action: str | None = None
    records_in_bundle: int = 0


class SyncPreviewResponse(BaseModel):
    total_bundles: int
    total_records: int
    counts: dict[str, int]
    limit: int
    offset: int
    items: list[SyncPreviewItemOut] = Field(default_factory=list)


class SyncExportBundle(BaseModel):
    bundle_version: str = "1.0"
    sync_id: UUID
    exported_at: datetime
    since: datetime | None = None
    source_device_name: str
    total_records: int
    counts: dict[str, int]
    payload: dict[str, list[dict[str, Any]]]


class ValveIdRemapping(BaseModel):
    valve_id: UUID
    old_valve_tag: str
    new_valve_tag: str
    old_passport_number: str | None = None
    new_passport_number: str
    new_qr_code_value: str
    reason: str


class CloudPullCandidateValve(BaseModel):
    valve_id: UUID
    valve_tag: str
    passport_number: str | None = None
    serial_number: str | None = None


class CloudPullRequest(BaseModel):
    tablet_device_name: str | None = Field(default="IVLMF-Workshop-Tablet")
    source_device_name: str | None = None
    since: datetime | None = None
    candidate_valves: list[CloudPullCandidateValve] = Field(default_factory=list)


class CloudPullResponse(BaseModel):
    cloud_head_timestamp: datetime
    highest_ivlmf_sequence: int
    next_available_tag: str
    conflicts: list[ValveIdRemapping] = Field(default_factory=list)
    cloud_delta: dict[str, list[dict[str, Any]]] = Field(default_factory=dict)
    delta_record_count: int = 0


class CloudSyncPushRequest(BaseModel):
    bundle: SyncExportBundle
    tablet_device_name: str | None = Field(default="IVLMF-Workshop-Tablet")
    pulled_cloud_head: datetime | None = None
    client_remappings: list[ValveIdRemapping] = Field(default_factory=list)


class CloudSyncPushResponse(BaseModel):
    cloud_reference: str
    cloud_head_timestamp: datetime
    records_processed: int
    records_succeeded: int
    records_failed: int
    remappings: list[ValveIdRemapping] = Field(default_factory=list)
    cloud_delta: dict[str, list[dict[str, Any]]] = Field(default_factory=dict)
    highest_ivlmf_sequence: int
    next_available_tag: str


class SyncAckRequest(BaseModel):
    sync_id: UUID
    sync_status: Literal["COMPLETED", "PARTIAL", "FAILED"] = "COMPLETED"
    cloud_reference: str | None = Field(
        default=None,
        description="Cloud receipt ID / batch ID returned by cloud server",
    )
    tablet_device_name: str | None = Field(default="IVLMF-Workshop-Tablet")
    tablet_serial_number: str | None = None
    records_succeeded: int | None = None
    records_failed: int = 0
    error_details: dict[str, Any] | None = None
    id_remappings: list[ValveIdRemapping] = Field(default_factory=list)


class SyncAckResponse(BaseModel):
    sync_id: UUID
    sync_status: str
    sync_completed_at: datetime
    cloud_reference: str | None = None
    new_dataset_version: str | None = None
    previous_dataset_version: str | None = None
    new_model_version: str | None = None
    previous_model_version: str | None = None
    retrained_models_count: int = 0
    applied_remappings: list[ValveIdRemapping] = Field(default_factory=list)


class SyncImportRequest(BaseModel):
    bundle_version: str = "1.0"
    cloud_reference: str | None = None
    tablet_device_name: str | None = Field(default="IVLMF-Workshop-Tablet")
    tablet_serial_number: str | None = None
    payload: dict[str, list[dict[str, Any]]] = Field(default_factory=dict)


class SyncImportResponse(BaseModel):
    sync_id: UUID
    sync_status: str
    records_processed: int
    records_succeeded: int
    records_failed: int
    imported_counts: dict[str, int]
    local_remappings: list[ValveIdRemapping] = Field(default_factory=list)
