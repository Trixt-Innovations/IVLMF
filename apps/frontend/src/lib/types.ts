export interface HealthResponse {
  status: 'ok' | 'degraded';
  service: string;
  database_connected: boolean;
  database_error: string | null;
  ai_engine: {
    onnx_model_loaded: boolean;
    active_execution_provider: string;
    available_execution_providers: string[];
    sklearn_models_loaded: string[];
    onnx_input_dim: number;
  };
  edge_device_name: string | null;
  last_cloud_sync_at: string | null;
}

export interface ValveSummary {
  valve_id: string;
  valve_tag: string;
  secondary_reference?: string | null;
  manufacturer: string | null;
  model_number: string | null;
  serial_number: string | null;
  valve_type: string | null;
  valve_size: string | null;
  orifice_designation: string | null;
  service_fluid: string | null;
  set_pressure: number | null;
  pressure_unit: string | null;
  installation_location: string | null;
  operational_status: string;
  created_at: string;
  updated_at: string;
}

export interface PassportSummary {
  passport_id: string;
  valve_id: string;
  passport_number: string | null;
  qr_code_value: string | null;
  passport_status: string;
  passport_version: number | null;
  created_at: string;
  last_accessed_at: string | null;
}

export interface ValveListItem {
  valve_id: string;
  valve_tag: string;
  secondary_reference?: string | null;
  passport_id: string | null;
  passport_number: string | null;
  manufacturer: string | null;
  valve_size: string | null;
  set_pressure: number | null;
  operational_status: string;
  health_score: number | null;
  visit_count: number;
}

export interface TwinStateSummary {
  twin_state_id: string;
  valve_id: string;
  operational_status: string | null;
  health_score: number | null;
  degradation_indicator: number | null;
  state_version: number;
  state_source: string | null;
  state_timestamp: string | null;
  updated_at: string | null;
}

export interface BenchTestRecordOut {
  test_id: string;
  visit_id: string;
  test_stage: string;
  test_type: string;
  test_date: string | null;
  required_set_pressure: number | null;
  pop_1_pressure: number | null;
  pop_2_pressure: number | null;
  reseat_pressure: number | null;
  height_1_mm: number | null;
  height_2_mm: number | null;
  pop_1_text_fail_flag: boolean;
  pop_2_text_fail_flag: boolean;
  hgt_2_text_fail_flag: boolean;
  remarks: string | null;
  test_result: string | null;
  data_origin: string;
}

export interface VisitWithTestOut {
  visit_id: string;
  valve_id: string;
  visit_number: number;
  work_order_number: string | null;
  removal_reason: string | null;
  date_received: string;
  date_completed: string | null;
  disposition: string;
  notes: string | null;
  bench_test: BenchTestRecordOut | null;
}

export interface PredictionOut {
  prediction_id: string;
  valve_id: string;
  model_id: string;
  prediction_timestamp: string | null;
  prediction_type: string | null;
  predicted_class: string | null;
  confidence_score: number | null;
  predicted_value: number | null;
  predicted_unit: string | null;
  inference_latency_ms: number | null;
  input_data_reference: Record<string, unknown> | null;
  prediction_status: string | null;
  expert_review_status: string | null;
  data_origin: string;
}

export interface RecommendationOut {
  recommendation_id: string;
  valve_id: string;
  visit_id: string | null;
  prediction_id: string | null;
  recommendation_timestamp: string | null;
  recommended_action: string | null;
  technical_justification: string | null;
  risk_priority: string | null;
  recommended_due_date: string | null;
  decision_status: string;
  decision_comments: string | null;
}

export interface RULPredictionOut {
  rul_prediction_id: string;
  valve_id: string;
  visit_id: string | null;
  visit_number: number | null;
  ai_prediction_id: string | null;
  degradation_assessment_id: string | null;
  prediction_timestamp: string | null;
  predicted_rul_days: number;
  predicted_rul_months: number;
  rul_unit: string;
  lower_bound_days: number;
  upper_bound_days: number;
  confidence_level: number;
  degradation_rate_per_day: number | null;
  failure_criterion: string;
  model_version: string;
  prediction_validity_status: string | null;
}

export interface RULSummaryOut {
  predicted_rul_days: number;
  predicted_rul_months: number;
  lower_bound_days: number;
  upper_bound_days: number;
  confidence_level: number;
  degradation_rate_per_day: number;
  degradation_indicator: number;
  failure_threshold_hi: number;
  validity_status: string;
  failure_criterion: string;
}

export interface PassportDetailResponse {
  valve: ValveSummary;
  passport: PassportSummary;
  has_history: boolean;
  next_action_hint: string;
  twin_state: TwinStateSummary | null;
  visits: VisitWithTestOut[];
  predictions: PredictionOut[];
  rul_predictions?: RULPredictionOut[];
  recommendations: RecommendationOut[];
}

export interface SyncStatusResponse {
  edge_device_name: string;
  edge_device_status: string;
  last_completed_upload_at: string | null;
  last_completed_download_at: string | null;
  pending_changes_since_last_upload: Record<string, number>;
  recent_sync_logs: Array<{
    sync_id: string;
    sync_direction: string | null;
    sync_started_at: string | null;
    sync_completed_at: string | null;
    records_processed: number | null;
    records_succeeded: number | null;
    records_failed: number | null;
    valves_count?: number;
    sync_status: string | null;
    cloud_reference: string | null;
  }>;
  active_dataset_version?: string | null;
  active_dataset_item_count?: number;
  archived_dataset_versions?: string[];
  active_model_version?: string | null;
  archived_model_versions?: string[];
}

export interface ValveIdRemapping {
  valve_id: string;
  old_valve_tag: string;
  new_valve_tag: string;
  old_passport_number?: string | null;
  new_passport_number: string;
  new_qr_code_value: string;
  reason: string;
}

export interface CloudPullCandidateValve {
  valve_id: string;
  valve_tag: string;
  passport_number?: string | null;
  serial_number?: string | null;
}

export interface CloudPullResponse {
  cloud_head_timestamp: string;
  highest_ivlmf_sequence: number;
  next_available_tag: string;
  conflicts: ValveIdRemapping[];
  cloud_delta: Record<string, Array<Record<string, unknown>>>;
  delta_record_count: number;
}

export interface SyncAckResponse {
  sync_id: string;
  sync_status: string;
  sync_completed_at: string;
  cloud_reference: string | null;
  new_dataset_version?: string | null;
  previous_dataset_version?: string | null;
  new_model_version?: string | null;
  previous_model_version?: string | null;
  retrained_models_count?: number;
  applied_remappings?: ValveIdRemapping[];
}

export interface SyncPreviewItemOut {
  test_id: string;
  visit_id: string;
  valve_id: string;
  valve_tag: string;
  secondary_reference?: string | null;
  passport_number: string | null;
  manufacturer: string | null;
  visit_number: number;
  test_date: string | null;
  required_set_pressure: number | null;
  pop_1_pressure: number | null;
  pop_2_pressure: number | null;
  reseat_pressure: number | null;
  test_result: string | null;
  predicted_condition: string | null;
  recommended_action: string | null;
  records_in_bundle: number;
}

export interface SyncPreviewResponse {
  total_bundles: number;
  total_records: number;
  counts: Record<string, number>;
  limit: number;
  offset: number;
  items: SyncPreviewItemOut[];
}

export interface SyncExportBundle {
  bundle_version: string;
  sync_id: string;
  exported_at: string;
  since: string | null;
  source_device_name: string;
  total_records: number;
  counts: Record<string, number>;
  payload: Record<string, Array<Record<string, unknown>>>;
}

export interface SyncAckRequest {
  sync_id: string;
  sync_status: 'COMPLETED' | 'PARTIAL' | 'FAILED';
  cloud_reference?: string | null;
  tablet_device_name?: string;
  tablet_serial_number?: string | null;
  records_succeeded?: number;
  records_failed?: number;
  error_details?: Record<string, unknown> | null;
  id_remappings?: ValveIdRemapping[];
}

export interface SyncImportRequest {
  bundle_version?: string;
  cloud_reference?: string | null;
  tablet_device_name?: string;
  tablet_serial_number?: string | null;
  payload: Record<string, Array<Record<string, unknown>>>;
}

export interface SyncImportResponse {
  sync_id: string;
  sync_status: string;
  records_processed: number;
  records_succeeded: number;
  records_failed: number;
  imported_counts: Record<string, number>;
  local_remappings?: ValveIdRemapping[];
}

export interface PassportCreatePayload {
  valve_tag?: string | null;
  secondary_reference?: string | null;
  passport_number?: string | null;
  manufacturer?: string | null;
  model_number?: string | null;
  serial_number?: string | null;
  valve_size?: string | null;
  inlet_size?: string | null;
  outlet_size?: string | null;
  orifice_designation?: string | null;
  set_pressure?: number | null;
  pressure_unit?: string;
  installation_location?: string | null;
}

export interface BenchTestPayload {
  set_pressure?: number | null;
  pop_1?: number | null;
  pop_2?: number | null;
  reseat_pressure?: number | null;
  hgt_1?: number | null;
  hgt_2?: number | null;
  pop_1_text_fail_flag?: boolean;
  pop_2_text_fail_flag?: boolean;
  hgt_2_text_fail_flag?: boolean;
  remarks?: string | null;
  test_date?: string | null;
  work_order_number?: string | null;
  notes?: string | null;
  data_origin?: 'REAL' | 'MANUAL' | 'SIMULATED';
}

export interface PhysicsViolationOut {
  code: string;
  law: string;
  severity: 'CRITICAL' | 'WARNING';
  likely_cause: 'DATA_OR_GAUGE_ERROR' | 'MECHANICAL_FAULT' | 'EITHER_DATA_OR_MECHANICAL';
  message: string;
  guidance: string;
}

export interface PhysicsResidualsOut {
  active_pop_pressure_bar: number | null;
  pop_to_reseat_margin_bar: number | null;
  actual_pop_blowdown_pct: number | null;
  pop_adjustment_delta_bar: number | null;
  pop_adjustment_delta_pct: number | null;
  screw_adjustment_delta_mm: number | null;
  effective_spring_rate_bar_per_mm: number | null;
  effective_spring_rate_pct_per_mm: number | null;
  hooke_law_consistent: boolean | null;
  estimated_orifice_area_mm2: number | null;
  estimated_spring_preload_kn: number | null;
}

export interface PhysicsPlausibilityOut {
  status: 'PLAUSIBLE' | 'SUSPICIOUS' | 'IMPLAUSIBLE';
  validity_impact: 'VALID' | 'PROVISIONAL' | 'INVALID';
  primary_attribution:
    | 'NONE'
    | 'DATA_OR_GAUGE_ERROR'
    | 'MECHANICAL_FAULT'
    | 'EITHER_DATA_OR_MECHANICAL';
  checks_run: number;
  summary: string;
  violations: PhysicsViolationOut[];
  residuals: PhysicsResidualsOut;
}

export interface InferenceResultOut {
  health_index_onnx: number;
  health_index_gbdt: number;
  fused_health_index: number;
  predicted_condition: string;
  condition_confidence: number;
  condition_probabilities: Record<string, number>;
  next_visit_failure_prob: number;
  is_anomaly: boolean;
  anomaly_score: number;
  is_cold_start: boolean;
  visit_number: number;
  execution_provider: string;
  inference_latency_ms: number;
  engineered_features: Record<string, number | string | null>;
  recommendation: {
    recommended_action: string;
    risk_priority: string;
    due_in_days: number;
    technical_justification: string;
  };
  rul?: RULSummaryOut;
  physics?: PhysicsPlausibilityOut;
}

export interface VisitPredictionResponse {
  visit_id: string;
  visit_number: number;
  test_id: string;
  primary_prediction_id: string;
  recommendation_id: string;
  twin_state_version: number;
  inference: InferenceResultOut;
}

export interface BackfillPredictionResponse {
  valve_id: string;
  passport_id: string;
  records_processed: number;
  results: VisitPredictionResponse[];
}
