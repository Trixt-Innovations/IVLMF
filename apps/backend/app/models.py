from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    Enum,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID as PostgreSQLUUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


def _enum(name: str, *values: str) -> Enum:
    return Enum(*values, name=name, native_enum=True)


DATA_ORIGIN = _enum("data_origin", "REAL", "SIMULATED", "MANUAL")
OPERATIONAL_STATUS = _enum(
    "operational_status", "IN_SERVICE", "IN_MAINTENANCE", "OUT_OF_SERVICE", "RETIRED"
)
PASSPORT_STATUS = _enum("passport_status", "ACTIVE", "SUSPENDED", "RETIRED")
ACCOUNT_STATUS = _enum("account_status", "ACTIVE", "DISABLED", "LOCKED")
COMPONENT_TYPE = _enum("component_type", "NOZZLE", "DISC")
INSPECTION_TYPE = _enum("inspection_type", "INCOMING", "IN_PROCESS", "FINAL", "PERIODIC")
INSPECTION_STAGE = _enum("inspection_stage", "AS_RECEIVED", "DISMANTLED", "ASSEMBLED")
INSPECTION_METHOD = _enum("inspection_method", "MANUAL", "MACHINE_VISION", "BOTH")
INSPECTION_RESULT = _enum("inspection_result", "PASS", "FAIL", "REQUIRES_FURTHER_EVALUATION")
MEASUREMENT_METHOD = _enum(
    "measurement_method", "MACHINE_VISION", "LASER_METROLOGY", "MANUAL", "REFERENCE_INSTRUMENT"
)
ACCEPTANCE_STATUS = _enum(
    "acceptance_status",
    "ACCEPTABLE",
    "UNACCEPTABLE",
    "INDETERMINATE",
    "PENDING_ENGINEERING_EVALUATION",
)
QUALITY_FLAG = _enum("quality_flag", "VALID", "QUESTIONABLE", "INVALID")
TEST_TYPE = _enum("test_type", "SET_PRESSURE", "LEAKAGE", "FUNCTIONAL", "OTHER")
TEST_STAGE = _enum("test_stage", "AS_FOUND", "AS_LEFT", "INTERMEDIATE")
TEST_RESULT = _enum("test_result", "PASS", "FAIL", "INDETERMINATE")
MAINTENANCE_TYPE = _enum("maintenance_type", "INSPECTION", "SERVICING", "OVERHAUL", "REPAIR")
MAINTENANCE_OUTCOME = _enum("maintenance_outcome", "COMPLETED", "PENDING", "UNSUCCESSFUL")
VISIT_DISPOSITION = _enum(
    "visit_disposition", "IN_PROGRESS", "RELEASED_TO_SERVICE", "REJECTED", "SCRAPPED"
)
REVIEW_STATUS = _enum("review_status", "UNREVIEWED", "ACCEPTED", "REJECTED")
ANNOTATION_METHOD = _enum("annotation_method", "EXPERT_LABELLED", "AI_GENERATED")
PREDICTION_STATUS = _enum("prediction_status", "COMPLETED", "FAILED", "REJECTED")
VALIDITY_STATUS = _enum("validity_status", "VALID", "PROVISIONAL", "INVALID")
DECISION_STATUS = _enum("decision_status", "PENDING", "APPROVED", "REJECTED", "DEFERRED")
MODEL_STATUS = _enum("model_status", "EXPERIMENTAL", "VALIDATED", "DEPLOYED", "RETIRED")
TWIN_STATE_SOURCE = _enum("twin_state_source", "MEASURED", "CALCULATED", "FUSED")
DATASET_SPLIT = _enum("dataset_split", "TRAIN", "VALIDATION", "TEST")
CALIBRATION_STATUS = _enum("calibration_status", "VALID", "EXPIRED", "OUT_OF_SERVICE")
SYNC_STATUS = _enum("sync_status", "PENDING", "COMPLETED", "PARTIAL", "FAILED")


class Base(DeclarativeBase):
    pass


class Role(Base):
    __tablename__ = "roles"

    role_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    role_name: Mapped[str] = mapped_column(
        String(100),
        nullable=False,
        unique=True,
        comment="System administrator, Maintenance engineer, Workshop technician, Inspection engineer, AI researcher, Read-only auditor",
    )
    description: Mapped[str | None] = mapped_column(Text)


class User(Base):
    __tablename__ = "users"

    user_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    full_name: Mapped[str] = mapped_column(String(150), nullable=False)
    username: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    password_hash: Mapped[str | None] = mapped_column(Text)
    role_id: Mapped[UUID] = mapped_column(ForeignKey("roles.role_id"), nullable=False)
    account_status: Mapped[str] = mapped_column(
        ACCOUNT_STATUS, nullable=False, server_default="ACTIVE"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AuditLog(Base):
    __tablename__ = "audit_logs"

    audit_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.user_id"))
    action_type: Mapped[str | None] = mapped_column(
        String(50), comment="INSERT, UPDATE, DELETE, REVIEW, EXPORT"
    )
    table_name: Mapped[str | None] = mapped_column(String(100))
    record_id: Mapped[UUID | None] = mapped_column(PostgreSQLUUID(as_uuid=True))
    old_values: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    new_values: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    action_timestamp: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    device_identifier: Mapped[str | None] = mapped_column(String(100))


class EdgeDevice(Base):
    __tablename__ = "edge_devices"

    device_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    device_name: Mapped[str | None] = mapped_column(String(100))
    device_type: Mapped[str | None] = mapped_column(
        String(50), comment="Edge computer, tablet, other"
    )
    device_serial_number: Mapped[str | None] = mapped_column(String(100))
    software_version: Mapped[str | None] = mapped_column(String(50))
    database_version: Mapped[str | None] = mapped_column(String(50))
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    device_status: Mapped[str | None] = mapped_column(
        String(30), comment="ACTIVE, OFFLINE, RETIRED"
    )


class SyncLog(Base):
    __tablename__ = "sync_logs"

    sync_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    sync_direction: Mapped[str | None] = mapped_column(String(20), comment="UPLOAD or DOWNLOAD")
    sync_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sync_completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    records_processed: Mapped[int | None] = mapped_column(Integer)
    records_succeeded: Mapped[int | None] = mapped_column(Integer)
    records_failed: Mapped[int | None] = mapped_column(Integer)
    sync_status: Mapped[str | None] = mapped_column(SYNC_STATUS)
    error_details: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    edge_device_id: Mapped[UUID | None] = mapped_column(ForeignKey("edge_devices.device_id"))
    cloud_reference: Mapped[str | None] = mapped_column(Text)


class Valve(Base):
    __tablename__ = "valves"

    valve_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    valve_tag: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    secondary_reference: Mapped[str | None] = mapped_column(
        String(100), comment="Legacy RV-XXXX / SN-XXXX / ROW-XXXX reference"
    )
    manufacturer: Mapped[str | None] = mapped_column(String(150))
    model_number: Mapped[str | None] = mapped_column(String(100))
    serial_number: Mapped[str | None] = mapped_column(String(100), unique=True)
    valve_type: Mapped[str | None] = mapped_column(String(100))
    valve_size: Mapped[str | None] = mapped_column(String(30))
    pressure_class: Mapped[str | None] = mapped_column(String(30))
    orifice_designation: Mapped[str | None] = mapped_column(String(30))
    service_fluid: Mapped[str | None] = mapped_column(String(100))
    design_pressure: Mapped[Decimal | None] = mapped_column(Numeric(12, 4))
    design_temperature: Mapped[Decimal | None] = mapped_column(Numeric(8, 2))
    set_pressure: Mapped[Decimal | None] = mapped_column(
        Numeric(12, 4), comment="AUTHORITATIVE required set pressure; do not duplicate in specifications"
    )
    pressure_unit: Mapped[str | None] = mapped_column(
        String(10), comment="Internal convention e.g. barg"
    )
    installation_location: Mapped[str | None] = mapped_column(Text)
    installation_date: Mapped[date | None] = mapped_column(Date)
    commissioning_date: Mapped[date | None] = mapped_column(Date)
    operational_status: Mapped[str] = mapped_column(
        OPERATIONAL_STATUS, nullable=False, server_default="IN_MAINTENANCE"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class DigitalValvePassport(Base):
    __tablename__ = "digital_valve_passports"

    passport_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    valve_id: Mapped[UUID] = mapped_column(
        ForeignKey("valves.valve_id"), nullable=False, unique=True, comment="One passport per valve"
    )
    passport_number: Mapped[str | None] = mapped_column(String(100), unique=True)
    qr_code_value: Mapped[str | None] = mapped_column(Text)
    passport_status: Mapped[str] = mapped_column(
        PASSPORT_STATUS, nullable=False, server_default="ACTIVE"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    last_accessed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    passport_version: Mapped[int | None] = mapped_column(Integer)


class ValveSpecification(Base):
    __tablename__ = "valve_specifications"

    specification_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    valve_id: Mapped[UUID] = mapped_column(ForeignKey("valves.valve_id"), nullable=False)
    manufacturer_model: Mapped[str | None] = mapped_column(String(100))
    body_material: Mapped[str | None] = mapped_column(String(100))
    nozzle_material: Mapped[str | None] = mapped_column(String(100))
    disc_material: Mapped[str | None] = mapped_column(String(100))
    seat_type: Mapped[str | None] = mapped_column(String(100))
    inlet_connection: Mapped[str | None] = mapped_column(String(100))
    outlet_connection: Mapped[str | None] = mapped_column(String(100))
    spring_identification: Mapped[str | None] = mapped_column(String(100))
    allowable_leakage: Mapped[Decimal | None] = mapped_column(Numeric(12, 6))
    leakage_test_standard: Mapped[str | None] = mapped_column(String(100))
    applicable_code: Mapped[str | None] = mapped_column(String(150))
    specification_document_path: Mapped[str | None] = mapped_column(Text)
    revision: Mapped[str | None] = mapped_column(String(30))
    recorded_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class WorkshopVisit(Base):
    __tablename__ = "workshop_visits"
    __table_args__ = (
        UniqueConstraint("valve_id", "visit_number", name="uq_workshop_visits_valve_visit_number"),
    )

    visit_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    valve_id: Mapped[UUID] = mapped_column(ForeignKey("valves.valve_id"), nullable=False, index=True)
    visit_number: Mapped[int] = mapped_column(Integer, nullable=False)
    work_order_number: Mapped[str | None] = mapped_column(String(100))
    removal_reason: Mapped[str | None] = mapped_column(Text)
    date_received: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    date_completed: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    date_returned_to_service: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    disposition: Mapped[str] = mapped_column(
        VISIT_DISPOSITION, nullable=False, server_default="IN_PROGRESS"
    )
    notes: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class ServiceHistory(Base):
    __tablename__ = "service_history"

    service_history_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    valve_id: Mapped[UUID] = mapped_column(ForeignKey("valves.valve_id"), nullable=False)
    visit_id: Mapped[UUID | None] = mapped_column(ForeignKey("workshop_visits.visit_id"))
    service_start: Mapped[date | None] = mapped_column(Date)
    service_end: Mapped[date | None] = mapped_column(Date)
    service_fluid: Mapped[str | None] = mapped_column(String(100))
    operating_conditions: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    reported_events: Mapped[str | None] = mapped_column(
        Text, comment="Plant-reported upsets or lift events"
    )
    source: Mapped[str | None] = mapped_column(String(150))
    data_origin: Mapped[str] = mapped_column(DATA_ORIGIN, nullable=False, server_default="REAL")


class Instrument(Base):
    __tablename__ = "instruments"

    instrument_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    instrument_tag: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    manufacturer: Mapped[str | None] = mapped_column(String(100))
    model_number: Mapped[str | None] = mapped_column(String(100))
    serial_number: Mapped[str | None] = mapped_column(String(100))
    instrument_type: Mapped[str | None] = mapped_column(
        String(50), comment="Laser sensor, camera, lens, pressure transducer, reference instrument"
    )
    measurement_range: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    resolution: Mapped[Decimal | None] = mapped_column(
        Numeric(14, 8), comment="CHECK (resolution > 0)"
    )
    accuracy_specification: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    calibration_date: Mapped[date | None] = mapped_column(Date)
    calibration_due_date: Mapped[date | None] = mapped_column(Date)
    calibration_status: Mapped[str | None] = mapped_column(CALIBRATION_STATUS)
    certificate_path: Mapped[str | None] = mapped_column(Text)


class InspectionRecord(Base):
    __tablename__ = "inspection_records"

    inspection_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    visit_id: Mapped[UUID] = mapped_column(ForeignKey("workshop_visits.visit_id"), nullable=False)
    inspection_reference: Mapped[str | None] = mapped_column(String(100), unique=True)
    inspection_type: Mapped[str | None] = mapped_column(INSPECTION_TYPE)
    inspection_date: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    inspector_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.user_id"))
    inspection_stage: Mapped[str | None] = mapped_column(INSPECTION_STAGE)
    inspection_method: Mapped[str | None] = mapped_column(INSPECTION_METHOD)
    visual_condition: Mapped[str | None] = mapped_column(Text)
    corrosion_detected: Mapped[bool | None]
    erosion_detected: Mapped[bool | None]
    wear_detected: Mapped[bool | None]
    damage_detected: Mapped[bool | None]
    contamination_detected: Mapped[bool | None]
    overall_condition: Mapped[str | None] = mapped_column(String(30))
    inspection_result: Mapped[str | None] = mapped_column(INSPECTION_RESULT)
    recommendation: Mapped[str | None] = mapped_column(Text)
    report_path: Mapped[str | None] = mapped_column(Text)
    data_origin: Mapped[str] = mapped_column(DATA_ORIGIN, nullable=False, server_default="REAL")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class SurfaceMeasurement(Base):
    __tablename__ = "surface_measurements"

    measurement_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    inspection_id: Mapped[UUID] = mapped_column(
        ForeignKey("inspection_records.inspection_id"), nullable=False
    )
    component_type: Mapped[str] = mapped_column(COMPONENT_TYPE, nullable=False)
    measurement_method: Mapped[str] = mapped_column(MEASUREMENT_METHOD, nullable=False)
    measurement_parameter: Mapped[str | None] = mapped_column(
        String(50), comment="Flatness, defect depth, diameter, defect count, defect area ..."
    )
    measured_value: Mapped[Decimal | None] = mapped_column(Numeric(14, 6))
    measurement_unit: Mapped[str | None] = mapped_column(
        String(20), comment="Required when accepted"
    )
    reference_value: Mapped[Decimal | None] = mapped_column(Numeric(14, 6))
    deviation_value: Mapped[Decimal | None] = mapped_column(Numeric(14, 6))
    acceptance_limit: Mapped[Decimal | None] = mapped_column(Numeric(14, 6))
    acceptance_status: Mapped[str | None] = mapped_column(ACCEPTANCE_STATUS)
    instrument_id: Mapped[UUID | None] = mapped_column(ForeignKey("instruments.instrument_id"))
    measurement_timestamp: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    operator_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.user_id"))
    measurement_quality: Mapped[str | None] = mapped_column(QUALITY_FLAG)
    data_origin: Mapped[str] = mapped_column(DATA_ORIGIN, nullable=False, server_default="REAL")
    notes: Mapped[str | None] = mapped_column(Text)


class MetrologyReading(Base):
    __tablename__ = "metrology_readings"

    reading_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    measurement_id: Mapped[UUID] = mapped_column(
        ForeignKey("surface_measurements.measurement_id"), nullable=False
    )
    instrument_id: Mapped[UUID | None] = mapped_column(ForeignKey("instruments.instrument_id"))
    raw_reading: Mapped[Decimal | None] = mapped_column(Numeric(16, 8))
    corrected_reading: Mapped[Decimal | None] = mapped_column(Numeric(16, 8))
    measurement_unit: Mapped[str | None] = mapped_column(String(20))
    reference_position: Mapped[Decimal | None] = mapped_column(Numeric(12, 6))
    timestamp: Mapped[datetime | None] = mapped_column(
        "timestamp", DateTime(timezone=True)
    )
    quality_flag: Mapped[str | None] = mapped_column(QUALITY_FLAG)
    calibration_reference: Mapped[str | None] = mapped_column(String(100))
    processing_version: Mapped[str | None] = mapped_column(String(50))
    data_origin: Mapped[str] = mapped_column(DATA_ORIGIN, nullable=False, server_default="REAL")


class InspectionImage(Base):
    __tablename__ = "inspection_images"

    image_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    inspection_id: Mapped[UUID] = mapped_column(
        ForeignKey("inspection_records.inspection_id"), nullable=False
    )
    component_type: Mapped[str] = mapped_column(COMPONENT_TYPE, nullable=False)
    image_path: Mapped[str] = mapped_column(Text, nullable=False)
    image_filename: Mapped[str | None] = mapped_column(String(255))
    image_format: Mapped[str | None] = mapped_column(String(20))
    image_width_px: Mapped[int | None] = mapped_column(Integer)
    image_height_px: Mapped[int | None] = mapped_column(Integer)
    camera_id: Mapped[UUID | None] = mapped_column(ForeignKey("instruments.instrument_id"))
    lens_id: Mapped[UUID | None] = mapped_column(ForeignKey("instruments.instrument_id"))
    illumination_configuration: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    working_distance_mm: Mapped[Decimal | None] = mapped_column(Numeric(8, 3))
    field_of_view_mm: Mapped[Decimal | None] = mapped_column(Numeric(8, 3))
    pixel_scale_mm: Mapped[Decimal | None] = mapped_column(Numeric(12, 8))
    calibration_reference: Mapped[str | None] = mapped_column(String(100))
    image_hash: Mapped[str | None] = mapped_column(
        String(128), comment="SHA-256 integrity hash"
    )
    captured_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    data_origin: Mapped[str] = mapped_column(DATA_ORIGIN, nullable=False, server_default="REAL")


class DefectAnnotation(Base):
    __tablename__ = "defect_annotations"

    annotation_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    image_id: Mapped[UUID] = mapped_column(ForeignKey("inspection_images.image_id"), nullable=False)
    defect_type: Mapped[str | None] = mapped_column(
        String(50), comment="Scratch, pitting, corrosion, erosion, other"
    )
    annotation_method: Mapped[str] = mapped_column(ANNOTATION_METHOD, nullable=False)
    geometry_type: Mapped[str | None] = mapped_column(
        String(20), comment="BOUNDING_BOX, POLYGON, MASK"
    )
    geometry_data: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    severity_class: Mapped[str | None] = mapped_column(String(30))
    review_status: Mapped[str] = mapped_column(
        REVIEW_STATUS, nullable=False, server_default="UNREVIEWED"
    )
    annotator_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.user_id"))
    annotation_timestamp: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class MaintenanceRecord(Base):
    __tablename__ = "maintenance_records"

    maintenance_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    visit_id: Mapped[UUID] = mapped_column(ForeignKey("workshop_visits.visit_id"), nullable=False)
    maintenance_type: Mapped[str | None] = mapped_column(MAINTENANCE_TYPE)
    maintenance_reason: Mapped[str | None] = mapped_column(Text)
    maintenance_start: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    maintenance_completion: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    technician_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.user_id"))
    as_found_condition: Mapped[str | None] = mapped_column(Text)
    work_performed: Mapped[str | None] = mapped_column(Text)
    parts_replaced: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    as_left_condition: Mapped[str | None] = mapped_column(Text)
    maintenance_outcome: Mapped[str | None] = mapped_column(MAINTENANCE_OUTCOME)
    work_report_path: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class ValveTestRecord(Base):
    __tablename__ = "valve_test_records"

    test_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    visit_id: Mapped[UUID] = mapped_column(ForeignKey("workshop_visits.visit_id"), nullable=False)
    maintenance_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("maintenance_records.maintenance_id")
    )
    test_stage: Mapped[str] = mapped_column(TEST_STAGE, nullable=False)
    test_type: Mapped[str] = mapped_column(TEST_TYPE, nullable=False)
    test_standard: Mapped[str | None] = mapped_column(String(100))
    test_date: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    test_pressure: Mapped[Decimal | None] = mapped_column(Numeric(12, 4))
    required_set_pressure: Mapped[Decimal | None] = mapped_column(
        Numeric(12, 4), comment="Snapshot of valves.set_pressure at test time"
    )
    measured_set_pressure: Mapped[Decimal | None] = mapped_column(Numeric(12, 4))
    pop_1_pressure: Mapped[Decimal | None] = mapped_column(
        Numeric(12, 4), comment="1st pop pressure (bar) mapped to AI feature pop_1"
    )
    pop_2_pressure: Mapped[Decimal | None] = mapped_column(
        Numeric(12, 4), comment="2nd pop pressure (bar) mapped to AI feature pop_2"
    )
    reseat_pressure: Mapped[Decimal | None] = mapped_column(
        Numeric(12, 4), comment="Reseat pressure (bar) used to derive blowdown_pct"
    )
    height_1_mm: Mapped[Decimal | None] = mapped_column(
        Numeric(12, 4), comment="1st adjusting screw height (mm) mapped to AI feature hgt_1"
    )
    height_2_mm: Mapped[Decimal | None] = mapped_column(
        Numeric(12, 4), comment="2nd adjusting screw height (mm) mapped to AI feature hgt_2"
    )
    pop_1_text_fail_flag: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        server_default="false",
        comment="True when 1st pop reading was recorded as non-numeric failure text",
    )
    pop_2_text_fail_flag: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        server_default="false",
        comment="True when 2nd pop reading was recorded as non-numeric failure text",
    )
    hgt_2_text_fail_flag: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        server_default="false",
        comment="True when 2nd height reading was recorded as non-numeric failure text",
    )
    remarks: Mapped[str | None] = mapped_column(
        Text, comment="Workshop test status or remark (e.g. OK, SERVICED, FAILED)"
    )
    leakage_rate: Mapped[Decimal | None] = mapped_column(Numeric(14, 8))
    leakage_unit: Mapped[str | None] = mapped_column(String(30))
    test_medium: Mapped[str | None] = mapped_column(String(50))
    test_result: Mapped[str | None] = mapped_column(TEST_RESULT)
    acceptance_criteria_reference: Mapped[str | None] = mapped_column(String(100))
    test_instrument_id: Mapped[UUID | None] = mapped_column(ForeignKey("instruments.instrument_id"))
    technician_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.user_id"))
    test_report_path: Mapped[str | None] = mapped_column(Text)
    data_origin: Mapped[str] = mapped_column(DATA_ORIGIN, nullable=False, server_default="REAL")


class BenchTestCurve(Base):
    __tablename__ = "bench_test_curves"

    curve_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    test_id: Mapped[UUID] = mapped_column(ForeignKey("valve_test_records.test_id"), nullable=False)
    curve_type: Mapped[str | None] = mapped_column(
        String(50), comment="Pressure, lift, temperature"
    )
    file_path: Mapped[str] = mapped_column(Text, nullable=False)
    file_hash: Mapped[str | None] = mapped_column(String(128))
    sample_rate_hz: Mapped[Decimal | None] = mapped_column(Numeric(12, 3))
    sample_count: Mapped[int | None] = mapped_column(Integer)
    summary_stats: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    instrument_id: Mapped[UUID | None] = mapped_column(ForeignKey("instruments.instrument_id"))
    data_origin: Mapped[str] = mapped_column(DATA_ORIGIN, nullable=False, server_default="REAL")


class FailureRecord(Base):
    __tablename__ = "failure_records"

    failure_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    valve_id: Mapped[UUID] = mapped_column(ForeignKey("valves.valve_id"), nullable=False)
    visit_id: Mapped[UUID | None] = mapped_column(ForeignKey("workshop_visits.visit_id"))
    test_id: Mapped[UUID | None] = mapped_column(ForeignKey("valve_test_records.test_id"))
    failure_mode: Mapped[str | None] = mapped_column(String(100))
    failure_criterion: Mapped[str] = mapped_column(Text, nullable=False)
    detected_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    censoring: Mapped[str | None] = mapped_column(
        String(30), comment="EVENT_OBSERVED, INTERVAL_CENSORED, RIGHT_CENSORED"
    )
    notes: Mapped[str | None] = mapped_column(Text)
    data_origin: Mapped[str] = mapped_column(DATA_ORIGIN, nullable=False, server_default="REAL")


class Dataset(Base):
    __tablename__ = "datasets"
    __table_args__ = (
        UniqueConstraint("dataset_name", "dataset_version", name="uq_datasets_name_version"),
    )

    dataset_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    dataset_name: Mapped[str] = mapped_column(String(150), nullable=False)
    dataset_version: Mapped[str] = mapped_column(String(100), nullable=False)
    purpose: Mapped[str | None] = mapped_column(
        String(100), comment="Defect detection, condition classification, health index, RUL"
    )
    description: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class DatasetValveSplit(Base):
    __tablename__ = "dataset_valve_splits"

    dataset_id: Mapped[UUID] = mapped_column(
        ForeignKey("datasets.dataset_id"), primary_key=True, nullable=False
    )
    valve_id: Mapped[UUID] = mapped_column(
        ForeignKey("valves.valve_id"), primary_key=True, nullable=False
    )
    split: Mapped[str] = mapped_column(DATASET_SPLIT, nullable=False)


class DatasetItem(Base):
    __tablename__ = "dataset_items"
    __table_args__ = (
        UniqueConstraint("dataset_id", "item_type", "item_ref_id", name="uq_dataset_items_source"),
    )

    item_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    dataset_id: Mapped[UUID] = mapped_column(ForeignKey("datasets.dataset_id"), nullable=False)
    valve_id: Mapped[UUID] = mapped_column(ForeignKey("valves.valve_id"), nullable=False)
    item_type: Mapped[str] = mapped_column(
        String(50), nullable=False, comment="IMAGE, ANNOTATION, MEASUREMENT, TEST, VISIT"
    )
    item_ref_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True),
        nullable=False,
        comment="ID in the source table named by item_type",
    )
    label_source: Mapped[str | None] = mapped_column(
        String(30), comment="EXPERT, REFERENCE_INSTRUMENT, SIMULATION"
    )


class ControlledDefectSample(Base):
    __tablename__ = "controlled_defect_samples"

    sample_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    sample_label: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    component_type: Mapped[str | None] = mapped_column(COMPONENT_TYPE)
    inspection_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("inspection_records.inspection_id")
    )
    defect_type: Mapped[str | None] = mapped_column(String(50))
    induction_method: Mapped[str | None] = mapped_column(Text)
    reference_value: Mapped[Decimal | None] = mapped_column(
        Numeric(14, 6), comment="Ground-truth measurement"
    )
    reference_unit: Mapped[str | None] = mapped_column(String(20))
    reference_instrument_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("instruments.instrument_id")
    )
    notes: Mapped[str | None] = mapped_column(Text)


class AIModel(Base):
    __tablename__ = "ai_models"
    __table_args__ = (
        UniqueConstraint("model_name", "model_version", name="uq_ai_models_name_version"),
    )

    model_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    model_name: Mapped[str] = mapped_column(String(150), nullable=False)
    model_type: Mapped[str | None] = mapped_column(
        String(50), comment="CNN, regression, classification, hybrid"
    )
    model_version: Mapped[str] = mapped_column(String(50), nullable=False)
    model_purpose: Mapped[str | None] = mapped_column(
        String(100), comment="Defect detection, condition assessment, health index, RUL"
    )
    framework: Mapped[str | None] = mapped_column(String(50))
    training_dataset_id: Mapped[UUID | None] = mapped_column(ForeignKey("datasets.dataset_id"))
    training_date: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    model_file_path: Mapped[str | None] = mapped_column(Text)
    model_checksum: Mapped[str | None] = mapped_column(String(128))
    deployment_target: Mapped[str | None] = mapped_column(String(50))
    validation_metrics: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    model_status: Mapped[str | None] = mapped_column(MODEL_STATUS)


class AIPrediction(Base):
    __tablename__ = "ai_predictions"

    prediction_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    valve_id: Mapped[UUID] = mapped_column(ForeignKey("valves.valve_id"), nullable=False)
    model_id: Mapped[UUID] = mapped_column(ForeignKey("ai_models.model_id"), nullable=False)
    inspection_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("inspection_records.inspection_id")
    )
    prediction_timestamp: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    prediction_type: Mapped[str | None] = mapped_column(
        String(50), comment="Defect classification, condition assessment, health index"
    )
    predicted_class: Mapped[str | None] = mapped_column(String(100))
    confidence_score: Mapped[Decimal | None] = mapped_column(Numeric(7, 6))
    predicted_value: Mapped[Decimal | None] = mapped_column(Numeric(16, 6))
    predicted_unit: Mapped[str | None] = mapped_column(String(30))
    inference_latency_ms: Mapped[Decimal | None] = mapped_column(Numeric(12, 3))
    input_data_reference: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    prediction_status: Mapped[str | None] = mapped_column(PREDICTION_STATUS)
    expert_review_status: Mapped[str | None] = mapped_column(
        REVIEW_STATUS, server_default="UNREVIEWED"
    )
    reviewer_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.user_id"))
    review_timestamp: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    data_origin: Mapped[str] = mapped_column(DATA_ORIGIN, nullable=False, server_default="REAL")


class PhysicsModelParameter(Base):
    __tablename__ = "physics_model_parameters"

    parameter_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    model_name: Mapped[str] = mapped_column(String(150), nullable=False)
    model_version: Mapped[str] = mapped_column(String(50), nullable=False)
    parameter_name: Mapped[str] = mapped_column(String(100), nullable=False)
    parameter_value: Mapped[Decimal | None] = mapped_column(Numeric(18, 8))
    parameter_unit: Mapped[str | None] = mapped_column(String(30))
    source_reference: Mapped[str | None] = mapped_column(Text)
    applicable_material: Mapped[str | None] = mapped_column(String(100))
    valid_from: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    valid_to: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class DegradationAssessment(Base):
    __tablename__ = "degradation_assessments"

    assessment_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    valve_id: Mapped[UUID] = mapped_column(ForeignKey("valves.valve_id"), nullable=False)
    visit_id: Mapped[UUID | None] = mapped_column(ForeignKey("workshop_visits.visit_id"))
    assessment_timestamp: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    physics_model_version: Mapped[str] = mapped_column(String(50), nullable=False)
    input_measurement_ids: Mapped[dict[str, Any] | list[Any] | None] = mapped_column(JSONB)
    degradation_indicator: Mapped[Decimal | None] = mapped_column(Numeric(14, 6))
    predicted_degradation_rate: Mapped[Decimal | None] = mapped_column(Numeric(14, 8))
    uncertainty_estimate: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    applicability_status: Mapped[str | None] = mapped_column(VALIDITY_STATUS)
    calculation_result: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    data_origin: Mapped[str] = mapped_column(DATA_ORIGIN, nullable=False, server_default="REAL")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class RULPrediction(Base):
    __tablename__ = "rul_predictions"

    rul_prediction_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    valve_id: Mapped[UUID] = mapped_column(ForeignKey("valves.valve_id"), nullable=False)
    ai_prediction_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("ai_predictions.prediction_id")
    )
    degradation_assessment_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("degradation_assessments.assessment_id")
    )
    prediction_timestamp: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    predicted_rul_value: Mapped[Decimal | None] = mapped_column(Numeric(14, 4))
    rul_unit: Mapped[str | None] = mapped_column(
        String(20), comment="HOURS, CYCLES, DAYS"
    )
    prediction_horizon: Mapped[Decimal | None] = mapped_column(Numeric(14, 4))
    failure_criterion: Mapped[str] = mapped_column(Text, nullable=False)
    lower_uncertainty_bound: Mapped[Decimal | None] = mapped_column(Numeric(14, 4))
    upper_uncertainty_bound: Mapped[Decimal | None] = mapped_column(Numeric(14, 4))
    confidence_level: Mapped[Decimal | None] = mapped_column(Numeric(5, 2))
    model_version: Mapped[str] = mapped_column(String(50), nullable=False)
    prediction_validity_status: Mapped[str | None] = mapped_column(VALIDITY_STATUS)
    data_origin: Mapped[str] = mapped_column(DATA_ORIGIN, nullable=False, server_default="REAL")


class MaintenanceRecommendation(Base):
    __tablename__ = "maintenance_recommendations"

    recommendation_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    valve_id: Mapped[UUID] = mapped_column(ForeignKey("valves.valve_id"), nullable=False)
    visit_id: Mapped[UUID | None] = mapped_column(ForeignKey("workshop_visits.visit_id"))
    prediction_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("ai_predictions.prediction_id")
    )
    degradation_assessment_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("degradation_assessments.assessment_id")
    )
    recommendation_timestamp: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    recommended_action: Mapped[str | None] = mapped_column(
        String(100), comment="Inspect, service, repair, replace, investigate"
    )
    technical_justification: Mapped[str | None] = mapped_column(Text)
    risk_priority: Mapped[str | None] = mapped_column(String(30))
    recommended_due_date: Mapped[date | None] = mapped_column(Date)
    decision_status: Mapped[str] = mapped_column(
        DECISION_STATUS, nullable=False, server_default="PENDING"
    )
    decision_maker_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.user_id"))
    decision_timestamp: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    decision_comments: Mapped[str | None] = mapped_column(Text)
    actual_action_reference: Mapped[UUID | None] = mapped_column(
        ForeignKey("maintenance_records.maintenance_id")
    )


class DigitalTwinState(Base):
    __tablename__ = "digital_twin_state"

    twin_state_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    valve_id: Mapped[UUID] = mapped_column(
        ForeignKey("valves.valve_id"), nullable=False, unique=True
    )
    state_timestamp: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    operational_status: Mapped[str | None] = mapped_column(OPERATIONAL_STATUS)
    health_score: Mapped[Decimal | None] = mapped_column(Numeric(6, 3))
    degradation_indicator: Mapped[Decimal | None] = mapped_column(Numeric(12, 6))
    last_visit_id: Mapped[UUID | None] = mapped_column(ForeignKey("workshop_visits.visit_id"))
    last_inspection_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("inspection_records.inspection_id")
    )
    last_maintenance_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("maintenance_records.maintenance_id")
    )
    last_test_id: Mapped[UUID | None] = mapped_column(ForeignKey("valve_test_records.test_id"))
    latest_ai_prediction_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("ai_predictions.prediction_id")
    )
    latest_degradation_assessment_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("degradation_assessments.assessment_id")
    )
    state_version: Mapped[int] = mapped_column(Integer, nullable=False)
    state_source: Mapped[str | None] = mapped_column(TWIN_STATE_SOURCE)
    updated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class DigitalTwinHistory(Base):
    __tablename__ = "digital_twin_history"
    __table_args__ = (
        UniqueConstraint("valve_id", "state_version", name="uq_digital_twin_history_version"),
    )

    history_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    valve_id: Mapped[UUID] = mapped_column(ForeignKey("valves.valve_id"), nullable=False)
    state_version: Mapped[int] = mapped_column(Integer, nullable=False)
    valid_from: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    valid_to: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    state_snapshot: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    trigger_event: Mapped[str | None] = mapped_column(
        String(50), comment="INSPECTION, TEST, MAINTENANCE, PREDICTION"
    )
    source_record_id: Mapped[UUID | None] = mapped_column(PostgreSQLUUID(as_uuid=True))


class ValidationExperiment(Base):
    __tablename__ = "validation_experiments"

    experiment_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    experiment_name: Mapped[str] = mapped_column(String(150), nullable=False)
    experiment_type: Mapped[str | None] = mapped_column(
        String(50), comment="AI, metrology, integration, usability"
    )
    objective: Mapped[str | None] = mapped_column(Text)
    protocol_version: Mapped[str | None] = mapped_column(String(50))
    dataset_id: Mapped[UUID | None] = mapped_column(ForeignKey("datasets.dataset_id"))
    model_id: Mapped[UUID | None] = mapped_column(ForeignKey("ai_models.model_id"))
    start_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    end_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    environment_description: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    experiment_status: Mapped[str | None] = mapped_column(
        String(30), comment="PLANNED, RUNNING, COMPLETED, INVALID"
    )
    data_origin: Mapped[str] = mapped_column(DATA_ORIGIN, nullable=False, server_default="REAL")


class ValidationMetric(Base):
    __tablename__ = "validation_metrics"

    metric_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    experiment_id: Mapped[UUID] = mapped_column(
        ForeignKey("validation_experiments.experiment_id"), nullable=False
    )
    metric_name: Mapped[str] = mapped_column(String(100), nullable=False)
    metric_value: Mapped[Decimal | None] = mapped_column(Numeric(18, 8))
    metric_unit: Mapped[str | None] = mapped_column(String(30))
    evaluation_split: Mapped[str | None] = mapped_column(DATASET_SPLIT)
    measurement_timestamp: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    reference_result: Mapped[Decimal | None] = mapped_column(Numeric(18, 8))
    evaluation_notes: Mapped[str | None] = mapped_column(Text)
