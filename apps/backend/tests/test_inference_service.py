from __future__ import annotations

import math
import unittest
from datetime import date
from decimal import Decimal
from typing import Any
from uuid import uuid4

import pandas as pd
from sqlalchemy import JSON, String, create_engine, select
from sqlalchemy.dialects.postgresql import JSONB, UUID as PostgreSQLUUID
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker

from app.models import (
    AIPrediction,
    Base,
    DigitalTwinHistory,
    DigitalTwinState,
    DigitalValvePassport,
    FailureRecord,
    MaintenanceRecommendation,
    Valve,
    WorkshopVisit,
)
from app.seed import DEFAULT_CSV_PATH, seed_database
from app.services.features import (
    BENCH_FEATURES,
    BenchTestInput,
    PreviousVisitContext,
    compute_feature_row,
    context_from_feature_row,
)
from app.services.inference import (
    EdgeInferenceEngine,
    backfill_historical_tests_and_infer,
    ensure_predictions_for_existing_history,
    record_new_test_and_infer,
)


@compiles(JSONB, "sqlite")
def _compile_jsonb_sqlite(type_: Any, compiler: Any, **kw: Any) -> str:
    return compiler.visit_JSON(JSON(), **kw)


@compiles(PostgreSQLUUID, "sqlite")
def _compile_uuid_sqlite(type_: Any, compiler: Any, **kw: Any) -> str:
    return compiler.visit_VARCHAR(String(36), **kw)


def _make_memory_session_factory() -> sessionmaker[Session]:
    engine = create_engine("sqlite+pysqlite:///:memory:")
    for table in Base.metadata.tables.values():
        for col in table.columns:
            if col.server_default is not None and "gen_random_uuid" in str(col.server_default.arg):
                col.server_default = None
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


class InferenceServiceTestSuite(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.inf_engine = EdgeInferenceEngine()

    def test_feature_parity_with_cleaned_dataset(self) -> None:
        """Verify compute_feature_row reproduces multi-visit features in cleaned_ivlmf_v2.csv."""
        df = pd.read_csv(DEFAULT_CSV_PATH)
        multi_valve_ids = (
            df.groupby("valve_id")["visit_number"]
            .max()
            .loc[lambda s: s >= 3]
            .index.tolist()
        )
        self.assertTrue(len(multi_valve_ids) > 0)

        sample_valve_id = multi_valve_ids[0]
        group = df[df["valve_id"] == sample_valve_id].sort_values("visit_number")

        prev_ctx: PreviousVisitContext | None = None
        for _, row in group.iterrows():
            t_date = (
                pd.to_datetime(row["test_date"]).date()
                if pd.notna(row["test_date"])
                else None
            )
            inp = BenchTestInput(
                set_pressure=None if pd.isna(row["set_pressure"]) else float(row["set_pressure"]),
                pop_1=None if pd.isna(row["pop_1"]) else float(row["pop_1"]),
                pop_2=None if pd.isna(row["pop_2"]) else float(row["pop_2"]),
                reseat_pressure=None if pd.isna(row["reseat_pressure"]) else float(row["reseat_pressure"]),
                hgt_1=None if pd.isna(row["hgt_1"]) else float(row["hgt_1"]),
                hgt_2=None if pd.isna(row["hgt_2"]) else float(row["hgt_2"]),
                pop_1_text_fail_flag=bool(int(row["pop_1_text_fail_flag"])),
                pop_2_text_fail_flag=bool(int(row["pop_2_text_fail_flag"])),
                hgt_2_text_fail_flag=bool(int(row["hgt_2_text_fail_flag"])),
                remarks=None if pd.isna(row["status/remark"]) else str(row["status/remark"]),
                test_date=t_date,
                visit_number=int(row["visit_number"]),
            )
            computed = compute_feature_row(
                valve_size=None if pd.isna(row["Size"]) else str(row["Size"]),
                orifice_designation=None if pd.isna(row["orifice_code"]) else str(row["orifice_code"]),
                manufacturer=None if pd.isna(row["Make"]) else str(row["Make"]),
                test_input=inp,
                prev_context=prev_ctx,
            )

            for feat in BENCH_FEATURES + ["is_failed_visit"]:
                expected = row[feat]
                actual = computed[feat]
                if feat in ("orifice_code", "make_norm"):
                    self.assertEqual(str(actual), str(expected), f"Mismatch on {feat}")
                elif pd.isna(expected):
                    self.assertTrue(
                        actual is None or math.isnan(float(actual)),
                        f"Expected NaN for {feat}, got {actual}",
                    )
                else:
                    self.assertAlmostEqual(
                        float(actual),
                        float(expected),
                        places=5,
                        msg=f"Mismatch on {feat} at visit {row['visit_number']}",
                    )

            prev_ctx = context_from_feature_row(computed, t_date)

    def test_all_three_operator_workflows(self) -> None:
        factory = _make_memory_session_factory()

        with factory() as session:
            # Seed baseline dataset for Case 1 verification
            seed_database(session)

            # --- CASE 1: Scan existing passport with history -> view predictions -> log follow-up test ---
            multi_visit_valve = session.scalar(
                select(Valve)
                .join(WorkshopVisit, WorkshopVisit.valve_id == Valve.valve_id)
                .where(WorkshopVisit.visit_number == 2)
                .limit(1)
            )
            self.assertIsNotNone(multi_visit_valve)
            assert multi_visit_valve is not None

            preds_initial = ensure_predictions_for_existing_history(
                session, valve=multi_visit_valve, engine=self.inf_engine
            )
            self.assertGreaterEqual(len(preds_initial), 10)  # >=2 visits * 5 models

            # Second scan should return cached DB predictions without duplicating
            preds_cached = ensure_predictions_for_existing_history(
                session, valve=multi_visit_valve, engine=self.inf_engine
            )
            self.assertEqual(len(preds_initial), len(preds_cached))

            # Log today's new bench test on this valve with history
            set_p = float(multi_visit_valve.set_pressure or 20.0)
            follow_up = record_new_test_and_infer(
                session,
                valve=multi_visit_valve,
                test_input=BenchTestInput(
                    set_pressure=set_p,
                    pop_1=round(set_p * 1.005, 3),
                    pop_2=round(set_p * 1.002, 3),
                    reseat_pressure=round(set_p * 0.92, 3),
                    hgt_1=18.2,
                    hgt_2=18.2,
                    remarks="OK",
                    test_date=date(2026, 11, 27),
                ),
                engine=self.inf_engine,
            )
            self.assertFalse(follow_up.inference.is_cold_start)
            self.assertGreaterEqual(follow_up.visit_number, 3)

            # --- CASE 2: Create new passport -> backfill 2 historical records (unsorted) -> infer ---
            backfill_valve = Valve(
                valve_id=uuid4(),
                valve_tag="RV-NEW-BACKFILL-01",
                manufacturer="Anderson Greenwood",
                valve_size="2J3",
                orifice_designation="J",
                set_pressure=Decimal("50.0000"),
                pressure_unit="barg",
                operational_status="IN_MAINTENANCE",
            )
            session.add(backfill_valve)
            session.add(
                DigitalValvePassport(
                    passport_id=uuid4(),
                    valve_id=backfill_valve.valve_id,
                    passport_number="DVP-RV-NEW-BACKFILL-01",
                    qr_code_value="ivlmf://passport/DVP-RV-NEW-BACKFILL-01",
                    passport_status="ACTIVE",
                    passport_version=1,
                )
            )
            session.flush()

            backfill_results = backfill_historical_tests_and_infer(
                session,
                valve=backfill_valve,
                historical_inputs=[
                    # Intentionally pass 2025 before 2023 to test chronological sorting!
                    BenchTestInput(
                        set_pressure=50.0,
                        pop_1=52.2,
                        pop_2=51.8,
                        reseat_pressure=44.5,
                        hgt_1=21.4,
                        hgt_2=20.9,
                        remarks="SERVICED",
                        test_date=date(2025, 6, 15),
                    ),
                    BenchTestInput(
                        set_pressure=50.0,
                        pop_1=50.1,
                        pop_2=50.0,
                        reseat_pressure=45.8,
                        hgt_1=20.5,
                        hgt_2=20.5,
                        remarks="OK",
                        test_date=date(2023, 6, 10),
                    ),
                ],
                engine=self.inf_engine,
            )
            self.assertEqual(len(backfill_results), 2)
            self.assertEqual(backfill_results[0].visit_number, 1)
            self.assertTrue(backfill_results[0].inference.is_cold_start)
            self.assertEqual(backfill_results[1].visit_number, 2)
            self.assertFalse(backfill_results[1].inference.is_cold_start)
            self.assertAlmostEqual(
                backfill_results[1].inference.engineered_features["in_service_height_creep_mm"],
                21.4 - 20.5,
                places=4,
            )
            self.assertEqual(
                backfill_results[1].inference.engineered_features["interval_days"],
                float((date(2025, 6, 15) - date(2023, 6, 10)).days),
            )

            # --- CASE 3: Brand-new cold-start passport -> no old records -> input failing new test ---
            cold_valve = Valve(
                valve_id=uuid4(),
                valve_tag="RV-COLD-START-01",
                manufacturer="Crosby",
                valve_size="3K4",
                orifice_designation="K",
                set_pressure=Decimal("100.0000"),
                pressure_unit="barg",
                operational_status="IN_MAINTENANCE",
            )
            session.add(cold_valve)
            session.flush()

            cold_res = record_new_test_and_infer(
                session,
                valve=cold_valve,
                test_input=BenchTestInput(
                    set_pressure=100.0,
                    pop_1=None,
                    pop_2=None,
                    reseat_pressure=None,
                    hgt_1=25.0,
                    hgt_2=None,
                    pop_1_text_fail_flag=True,
                    hgt_2_text_fail_flag=True,
                    remarks="FAILED - leaked heavily on bench",
                    test_date=date(2026, 11, 27),
                ),
                engine=self.inf_engine,
            )
            session.commit()

            self.assertEqual(cold_res.visit_number, 1)
            self.assertTrue(cold_res.inference.is_cold_start)
            self.assertEqual(cold_res.inference.predicted_condition, "FAILED")
            self.assertEqual(
                cold_res.inference.recommendation.recommended_action,
                "REPAIR_OR_OVERHAUL",
            )
            self.assertEqual(cold_valve.operational_status, "OUT_OF_SERVICE")

            twin = session.scalar(
                select(DigitalTwinState).where(DigitalTwinState.valve_id == cold_valve.valve_id)
            )
            self.assertIsNotNone(twin)
            assert twin is not None
            self.assertEqual(twin.state_version, 1)

            hist = session.scalars(
                select(DigitalTwinHistory).where(DigitalTwinHistory.valve_id == cold_valve.valve_id)
            ).all()
            self.assertEqual(len(hist), 1)

            recs = session.scalars(
                select(MaintenanceRecommendation).where(
                    MaintenanceRecommendation.valve_id == cold_valve.valve_id
                )
            ).all()
            self.assertEqual(len(recs), 1)

            failures = session.scalars(
                select(FailureRecord).where(FailureRecord.valve_id == cold_valve.valve_id)
            ).all()
            self.assertEqual(len(failures), 1)


if __name__ == "__main__":
    unittest.main()
