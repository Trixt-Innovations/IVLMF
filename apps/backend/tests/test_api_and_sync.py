from __future__ import annotations

import time
import unittest
from collections.abc import Generator
from typing import Any
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import JSON, String, create_engine
from sqlalchemy.dialects.postgresql import JSONB, UUID as PostgreSQLUUID
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.deps import get_db
from app.main import app
from app.models import Base
from app.seed import seed_database


@compiles(JSONB, "sqlite")
def _compile_jsonb_sqlite(type_: Any, compiler: Any, **kw: Any) -> str:
    return compiler.visit_JSON(JSON(), **kw)


@compiles(PostgreSQLUUID, "sqlite")
def _compile_uuid_sqlite(type_: Any, compiler: Any, **kw: Any) -> str:
    return compiler.visit_VARCHAR(String(36), **kw)


def _build_test_session_factory() -> sessionmaker[Session]:
    engine = create_engine(
        "sqlite+pysqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    for table in Base.metadata.tables.values():
        for col in table.columns:
            if col.server_default is not None and "gen_random_uuid" in str(col.server_default.arg):
                col.server_default = None
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


class FastAPIAndSyncTestSuite(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.factory = _build_test_session_factory()
        with cls.factory() as session:
            seed_database(session)

        def _override_get_db() -> Generator[Session, None, None]:
            db = cls.factory()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = _override_get_db
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls) -> None:
        app.dependency_overrides.clear()

    def test_health_and_valve_search(self) -> None:
        health = self.client.get("/api/health")
        self.assertEqual(health.status_code, 200)
        body = health.json()
        self.assertEqual(body["status"], "ok")
        self.assertTrue(body["database_connected"])
        self.assertTrue(body["ai_engine"]["onnx_model_loaded"])

        valves = self.client.get("/api/valves", params={"q": "Anderson", "limit": 5})
        self.assertEqual(valves.status_code, 200)
        items = valves.json()
        self.assertEqual(len(items), 5)
        self.assertIsNotNone(items[0]["passport_number"])
        self.assertTrue(items[0]["valve_tag"].startswith("IVLMF-"))
        self.assertTrue(items[0]["secondary_reference"].startswith("RV-"))

        all_valves = self.client.get("/api/valves", params={"limit": 200})
        self.assertEqual(all_valves.status_code, 200)
        for v in all_valves.json():
            sec = (v.get("secondary_reference") or "").upper()
            self.assertFalse(sec.startswith("SN-"))
            self.assertFalse(sec.startswith("ROW-"))

        auto_created = self.client.post(
            "/api/passports",
            json={
                "secondary_reference": "RV-AUTO-TEST",
                "manufacturer": "Crosby",
                "model_number": "JOS-E-54",
                "inlet_size": "2",
                "outlet_size": "3",
                "orifice_designation": "J",
                "set_pressure": 25.0,
            },
        )
        self.assertEqual(auto_created.status_code, 201)
        ac = auto_created.json()
        self.assertTrue(ac["valve"]["valve_tag"].startswith("IVLMF-"))
        self.assertEqual(ac["valve"]["valve_size"], "2J3")
        self.assertEqual(ac["valve"]["model_number"], "JOS-E-54")

    def test_case_1_qr_scan_existing_history_and_followup_test(self) -> None:
        # Scan via full QR URI containing slashes
        scan = self.client.get(
            "/api/passports/lookup",
            params={"code": "ivlmf://passport/DVP-RV-1936"},
        )
        self.assertEqual(scan.status_code, 200)
        detail = scan.json()
        self.assertTrue(detail["has_history"])
        self.assertGreaterEqual(len(detail["visits"]), 1)
        self.assertGreaterEqual(len(detail["predictions"]), 5)
        self.assertGreaterEqual(len(detail["rul_predictions"]), 1)
        self.assertGreater(detail["rul_predictions"][0]["predicted_rul_days"], 0)
        prev_visits = len(detail["visits"])

        # Submit follow-up bench test on RV-1936
        new_test = self.client.post(
            "/api/passports/DVP-RV-1936/tests",
            json={
                "pop_1": 94.8,
                "pop_2": 94.6,
                "reseat_pressure": 86.2,
                "hgt_1": 22.1,
                "hgt_2": 22.1,
                "remarks": "OK",
                "test_date": "2026-11-27",
            },
        )
        self.assertEqual(new_test.status_code, 201)
        res = new_test.json()
        self.assertEqual(res["visit_number"], prev_visits + 1)
        self.assertFalse(res["inference"]["is_cold_start"])
        self.assertGreater(res["inference"]["rul"]["predicted_rul_days"], 0)

    def test_case_2_create_passport_and_backfill_old_records(self) -> None:
        created = self.client.post(
            "/api/passports",
            json={
                "valve_tag": "RV-API-BACKFILL-01",
                "manufacturer": "Anderson Greenwood",
                "valve_size": "2J3",
                "set_pressure": 40.0,
            },
        )
        self.assertEqual(created.status_code, 201)
        p_body = created.json()
        self.assertFalse(p_body["has_history"])
        self.assertEqual(p_body["valve"]["orifice_designation"], "J")
        passport_id = p_body["passport"]["passport_id"]

        backfill = self.client.post(
            f"/api/passports/{passport_id}/backfill",
            json={
                "records": [
                    {
                        "pop_1": 41.6,
                        "pop_2": 41.2,
                        "reseat_pressure": 36.0,
                        "hgt_1": 19.8,
                        "hgt_2": 19.2,
                        "remarks": "SERVICED",
                        "test_date": "2025-05-20",
                    },
                    {
                        "pop_1": 40.1,
                        "pop_2": 40.0,
                        "reseat_pressure": 36.6,
                        "hgt_1": 19.0,
                        "hgt_2": 19.0,
                        "remarks": "OK",
                        "test_date": "2023-05-15",
                    },
                ]
            },
        )
        self.assertEqual(backfill.status_code, 201)
        bf = backfill.json()
        self.assertEqual(bf["records_processed"], 2)
        self.assertEqual(bf["results"][0]["visit_number"], 1)
        self.assertTrue(bf["results"][0]["inference"]["is_cold_start"])
        self.assertEqual(bf["results"][1]["visit_number"], 2)
        self.assertFalse(bf["results"][1]["inference"]["is_cold_start"])

        # Re-scan should now report has_history = True
        rescan = self.client.get(f"/api/passports/{passport_id}")
        self.assertEqual(rescan.status_code, 200)
        self.assertTrue(rescan.json()["has_history"])
        self.assertEqual(len(rescan.json()["visits"]), 2)

    def test_case_3_cold_start_test_and_recommendation_approval(self) -> None:
        created = self.client.post(
            "/api/passports",
            json={
                "valve_tag": "RV-API-COLD-01",
                "manufacturer": "Crosby",
                "valve_size": "3K4",
                "set_pressure": 80.0,
            },
        )
        self.assertEqual(created.status_code, 201)
        passport_num = created.json()["passport"]["passport_number"]

        cold_test = self.client.post(
            f"/api/passports/{passport_num}/tests",
            json={
                "pop_1_text_fail_flag": True,
                "hgt_2_text_fail_flag": True,
                "hgt_1": 24.0,
                "remarks": "FAILED - seat damaged",
                "test_date": "2026-11-27",
            },
        )
        self.assertEqual(cold_test.status_code, 201)
        pred_body = cold_test.json()
        self.assertTrue(pred_body["inference"]["is_cold_start"])
        self.assertEqual(pred_body["inference"]["predicted_condition"], "FAILED")
        self.assertEqual(
            pred_body["inference"]["recommendation"]["recommended_action"],
            "REPAIR_OR_OVERHAUL",
        )

        rec_id = pred_body["recommendation_id"]
        approve = self.client.patch(
            f"/api/recommendations/{rec_id}",
            json={
                "decision_status": "APPROVED",
                "decision_comments": "Approved for full seat overhaul before return to service.",
            },
        )
        self.assertEqual(approve.status_code, 200)
        self.assertEqual(approve.json()["decision_status"], "APPROVED")

        # Stateless preview endpoint check
        preview = self.client.post(
            "/api/predict/preview",
            json={
                "valve_size": "1.5F3",
                "manufacturer": "Anderson Greenwood",
                "set_pressure": 50.0,
                "pop_1": 50.1,
                "pop_2": 50.0,
                "reseat_pressure": 45.5,
                "hgt_1": 17.0,
                "hgt_2": 17.0,
                "remarks": "OK",
            },
        )
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(preview.json()["predicted_condition"], "OK")

    def test_tablet_data_mule_sync_export_ack_incremental_and_import(self) -> None:
        # Verify read-only paginated preview BEFORE export (must not create any PENDING SyncLog)
        preview_p1 = self.client.get("/api/sync/preview", params={"limit": 2, "offset": 0})
        self.assertEqual(preview_p1.status_code, 200)
        p1_body = preview_p1.json()
        self.assertGreaterEqual(p1_body["total_bundles"], 1)
        self.assertGreater(p1_body["total_records"], 0)
        self.assertLessEqual(len(p1_body["items"]), 2)
        if p1_body["total_bundles"] > 2:
            preview_p2 = self.client.get("/api/sync/preview", params={"limit": 2, "offset": 2})
            self.assertEqual(preview_p2.status_code, 200)
            self.assertNotEqual(
                preview_p2.json()["items"][0]["test_id"],
                p1_body["items"][0]["test_id"],
            )

        # Clean any newly tested rows created by earlier tests in this class so we verify baseline seed state first
        exp_initial = self.client.get("/api/sync/export")
        self.assertEqual(exp_initial.status_code, 200)
        initial_bundle = exp_initial.json()
        # Only the tests created in test_case_1..3 above (not the 835 seeded baseline records!) should appear
        self.assertLess(initial_bundle["counts"]["test_records"], 10)

        # Calling export a second time BEFORE ack must reuse the exact same sync_id (no duplicate PENDING bundles)
        exp_repeat = self.client.get("/api/sync/export")
        self.assertEqual(exp_repeat.status_code, 200)
        repeat_bundle = exp_repeat.json()
        self.assertEqual(repeat_bundle["sync_id"], initial_bundle["sync_id"])
        self.assertEqual(repeat_bundle["total_records"], initial_bundle["total_records"])

        # Add 1 more newly tested valve before acknowledging
        self.client.post(
            "/api/passports",
            json={
                "valve_tag": "RV-DELTA-ONLY-01",
                "manufacturer": "Consolidated",
                "valve_size": "DN40",
                "set_pressure": 25.0,
            },
        )
        self.client.post(
            "/api/passports/RV-DELTA-ONLY-01/tests",
            json={
                "pop_1": 25.1,
                "pop_2": 25.0,
                "reseat_pressure": 22.8,
                "hgt_1": 15.0,
                "hgt_2": 15.0,
                "remarks": "OK",
            },
        )

        # Re-pulling updates the existing pending bundle in place with the same sync_id
        exp_1 = self.client.get("/api/sync/export")
        self.assertEqual(exp_1.status_code, 200)
        bundle_1 = exp_1.json()
        self.assertEqual(bundle_1["sync_id"], initial_bundle["sync_id"])
        self.assertLess(bundle_1["counts"]["valves"], 10)
        sync_id_1 = bundle_1["sync_id"]

        # Tablet acknowledges cloud upload receipt -> creates new dataset copy (v3) & retrains models (v2)
        ack = self.client.post(
            "/api/sync/ack",
            json={
                "sync_id": sync_id_1,
                "sync_status": "COMPLETED",
                "cloud_reference": "cloud-receipt-20261127-01",
                "tablet_device_name": "IVLMF-Workshop-Tablet-A",
                "tablet_serial_number": "TAB-SN-001",
            },
        )
        self.assertEqual(ack.status_code, 200)
        ack_body = ack.json()
        self.assertEqual(ack_body["sync_status"], "COMPLETED")
        self.assertEqual(ack_body["previous_dataset_version"], "v2")
        self.assertEqual(ack_body["new_dataset_version"], "v3")
        self.assertEqual(ack_body["previous_model_version"], "v1")
        self.assertEqual(ack_body["new_model_version"], "v2")
        self.assertEqual(ack_body["retrained_models_count"], 5)

        # Immediately after ack + dataset v3 ingestion, pending sync count must be 0 across all tables!
        status_after_ack = self.client.get("/api/sync/status")
        self.assertEqual(status_after_ack.status_code, 200)
        st_body = status_after_ack.json()
        self.assertEqual(sum(st_body["pending_changes_since_last_upload"].values()), 0)
        self.assertEqual(st_body["active_dataset_version"], "v3")
        self.assertIn("v2", st_body["archived_dataset_versions"])
        self.assertEqual(st_body["active_model_version"], "v2")
        self.assertIn("v1", st_body["archived_model_versions"])

        # Remove temporary v3 CSV / v2 model test artifacts created during unit test run
        from pathlib import Path
        import shutil
        repo_root = Path(__file__).resolve().parents[3]
        for p in [
            repo_root / "data" / "cleaned_ivlmf_v3.csv",
            repo_root / "data" / "versions" / "cleaned_ivlmf_v3.csv",
        ]:
            if p.exists():
                p.unlink()
        v2_art = repo_root / "artifacts" / "versions" / "v2"
        if v2_art.exists():
            shutil.rmtree(v2_art)
        v1_art = repo_root / "artifacts" / "versions" / "v1"
        if (v1_art / "sklearn").exists():
            for item in (v1_art / "sklearn").iterdir():
                if item.is_file():
                    shutil.copy2(item, repo_root / "artifacts" / "sklearn" / item.name)
        if (v1_art / "jetson_pytorch").exists():
            for item in (v1_art / "jetson_pytorch").iterdir():
                if item.is_file():
                    shutil.copy2(item, repo_root / "artifacts" / "jetson_pytorch" / item.name)
        for d in [
            repo_root / "artifacts" / "versions",
            repo_root / "data" / "versions",
        ]:
            if d.exists():
                shutil.rmtree(d)

        # Tablet imports a valve + passport + historical visit pulled down from Cloud
        cloud_valve_id = str(uuid4())
        cloud_visit_id = str(uuid4())
        imp = self.client.post(
            "/api/sync/import",
            json={
                "cloud_reference": "cloud-down-batch-09",
                "tablet_device_name": "IVLMF-Workshop-Tablet-A",
                "payload": {
                    "valves": [
                        {
                            "valve_id": cloud_valve_id,
                            "valve_tag": "RV-CLOUD-900",
                            "manufacturer": "Anderson Greenwood",
                            "valve_size": "1.5F3",
                            "orifice_designation": "F",
                            "set_pressure": 60.0,
                            "operational_status": "IN_SERVICE",
                        }
                    ],
                    "passports": [
                        {
                            "passport_id": str(uuid4()),
                            "valve_id": cloud_valve_id,
                            "passport_number": "DVP-RV-CLOUD-900",
                            "qr_code_value": "ivlmf://passport/DVP-RV-CLOUD-900",
                        }
                    ],
                    "visits": [
                        {
                            "visit_id": cloud_visit_id,
                            "valve_id": cloud_valve_id,
                            "visit_number": 1,
                            "date_received": "2025-09-01T00:00:00Z",
                            "disposition": "RELEASED_TO_SERVICE",
                        }
                    ],
                    "test_records": [
                        {
                            "test_id": str(uuid4()),
                            "visit_id": cloud_visit_id,
                            "test_stage": "AS_FOUND",
                            "test_type": "SET_PRESSURE",
                            "test_date": "2025-09-01T00:00:00Z",
                            "required_set_pressure": 60.0,
                            "pop_1_pressure": 60.2,
                            "pop_2_pressure": 60.1,
                            "reseat_pressure": 54.8,
                            "height_1_mm": 17.5,
                            "height_2_mm": 17.5,
                            "remarks": "OK",
                        }
                    ],
                },
            },
        )
        self.assertEqual(imp.status_code, 200)
        self.assertEqual(imp.json()["sync_status"], "COMPLETED")
        self.assertEqual(imp.json()["records_succeeded"], 4)

        # Operator scans the newly imported cloud passport -> gets Edge AI predictions immediately!
        cloud_scan = self.client.get("/api/passports/RV-CLOUD-900")
        self.assertEqual(cloud_scan.status_code, 200)
        self.assertTrue(cloud_scan.json()["has_history"])
        self.assertEqual(len(cloud_scan.json()["predictions"]), 5)


if __name__ == "__main__":
    unittest.main()
